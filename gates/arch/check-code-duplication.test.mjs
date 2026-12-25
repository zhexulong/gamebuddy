/**
 * The falsifier for `tools/check-code-duplication.mjs`: every verdict seen red once, against jscpd's real report.
 *
 * The pure cases drive `groupClones`/`evaluateGroups` over hand-written pair readings, which is how the rule's
 * boundaries (39 vs 40 tokens, 2 vs 3 sites) and both baseline directions are pinned without a scanner. The
 * end-to-end cases build a throwaway tree, run the installed jscpd binary over it, and read the report the gate
 * itself reads - so the grouping is proved against the tokeniser's own output rather than against a fixture that
 * agrees with my reading of it by construction.
 *
 * red-proof: inject  a fourth copy of the admission body into a tree whose baseline records three ->
 *                    `clone_group_grew:<hash>: now 4 sites at ...`; the three copies with no baseline ->
 *                    `clone_group:...tokens:3sites: Alpha.cs:1, Bravo.cs:1, Charlie.cs:1`; two copies against a
 *                    three-site entry -> `stale_clone_baseline:<hash>`; a tree with no source file -> `blocked`
 *                    `code_duplication_examined_no_files`; a declared `typescript` format with no TypeScript file ->
 *                    `blocked` `format_examined_no_files:typescript`; a config naming another population ->
 *                    `jscpd_config_disagrees:<field>` for path, format, ignore and both thresholds.
 * red-proof: inject  a fourth copy of a baselined group that is written but not staged -> `untracked_not_counted 1` and the
 *                    verdict still `passed`, because the population is the index; `git add` the same file -> the same
 *                    group reads `clone_group_grew:<hash>: now 4 sites ...` and `untracked_not_counted` disappears
 *                    (tools/check-code-duplication.test.mjs)
 * red-proof: inject  a baseline recording 4 sites beside a tree with 3 -> `recordShrinks` lowers the entry to those 3 and
 *                    the next reading has no findings at all; a group that grew -> the payload is the recorded entries
 *                    byte for byte and `clone_group_grew` still fails; an unrecorded group -> no entry is ever added, now
 *                    or on the run after; no baseline file -> `baseline_shrink_refused`.
 * red-proof: inject  a tree whose baseline records one group and whose fourth copy has landed -> the CLI
 *                    `--root <fixture> --write-baseline` prints `baseline_write_refused: 1 group(s) are new or grew`,
 *                    exits 1 and leaves the baseline file byte-identical; with no baseline it prints `baseline_created`,
 *                    and with the fourth copy removed it prints `baseline_written` - so the refusal is a condition on
 *                    the tree, not a refusal to write.
 * red-proof: inject  one recorded group at three runner sites beside one recorded group at three host sites ->
 *                    `debt: 2 groups · 6 sites · of which runners 1 groups / 3 sites`; the same groups unrecorded ->
 *                    `debt: 0 groups · 0 sites …` beside `new 2`; one runner site beside two host sites ->
 *                    `of which runners 1 groups / 1 sites`; a blocked reading -> `debt: not measured · <reason>`.
 * red-proof: inject  three tools files sharing only an import preamble and a const -> `syntax-floor 1 (3 sites) ·
 *                    duplication 0 (0 sites)` and status `passed`; the same three files with one function body copied
 *                    instead -> `duplication 1 (3 sites)` and `clone_group:<n>tokens:3sites:` naming all three,
 *                    status `failed` - the only variable between the two trees is whether the block below the preamble is
 *                    a body, so the split is what decides the verdict.
 * red-proof: inject  a tree whose three copies are committed -> the finding carries `attribution.commit`,
 *                    `attribution.date` and the commit subject beside its `detail`; the same tree with no commit ->
 *                    `unrecorded (no commit holds <file>)` and the verdict is unchanged.
 * red-proof: inject  a tracked source file whose worktree bytes are not the index's -> `--write-baseline` and
 *                    `--record-shrinks` print `baseline_would_record_uncommitted_measurements:<file>`, exit 1 and write
 *                    nothing; an unstaged `*.test.cs` (a path the scanner never reads) refuses nothing, and the same
 *                    bytes once staged are measured and refused as the growth they are
 *                    (tools/check-code-duplication.test.mjs, tools/scripts/pre-commit.test.mjs)
 * red-proof: inject  a group recorded in the baseline whose text is an import preamble ->
 *                    `syntax_floor_clone_baselined:<hash>`, status `failed`, and `--record-shrinks` deletes that entry
 *                    (`removed 1`) without adding anything.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { after, test } from "node:test";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";
import { RUNNER_FILE, runnerFiles } from "../stardew/check-native-local-runner-scaffold.mjs";
import {
  attributionLine,
  baselinePayload,
  baselineWriteRefusal,
  censusLine,
  checkCodeDuplication,
  configDisagreements,
  debtLine,
  declaredLine,
  evaluateGroups,
  FACADE,
  FORMATS,
  facadeLine,
  firstLineOf,
  groupClones,
  groupHash,
  groupKind,
  hasStatementBlock,
  IGNORES,
  isFacadeOnly,
  isRunnerSite,
  MIN_LINES,
  MIN_TOKENS,
  normaliseSitePath,
  readBaseline,
  readDeclarations,
  recordShrinks,
  runJscpd,
  SOURCE_TREES,
  STRUCTURAL,
  serialiseBaseline,
  tokenCountLine,
  untrackedSources,
} from "./check-code-duplication.mjs";

const REPO = repositoryRoot(import.meta.url);
const GATE = join(REPO, "gates/arch/check-code-duplication.mjs");
const workspaces = [];

after(() => {
  for (const workspace of workspaces) rmSync(workspace, { recursive: true, force: true });
});

/** `git` in a fixture tree. The gate's population is the index, so a fixture has to have one. */
const git = (root, args) => execFileSync("git", args, { cwd: root, stdio: "ignore" });

/** A throwaway tree: `files` is `{ "host/src/a.cs": "..." }`, and `jscpd.json` declares `trees`/`formats`. */
function workspace(files, { trees = ["host/src"], formats = ["csharp"] } = {}) {
  const root = mkdtempSync(join(tmpdir(), "gamebuddy-duplication-"));
  workspaces.push(root);
  mkdirSync(join(root, "host/src"), { recursive: true });
  for (const [relative, content] of Object.entries(files)) {
    const target = join(root, relative);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, "utf8");
  }
  writeFileSync(
    join(root, "jscpd.json"),
    JSON.stringify({ path: trees, format: formats, ignore: IGNORES, minTokens: MIN_TOKENS, minLines: MIN_LINES }),
    "utf8",
  );
  git(root, ["init", "--quiet"]);
  git(root, ["add", "-A"]);
  return { root, trees, formats };
}

/**
 * The eight-step body the real tree repeats under 24 method names: `receiptsByRequestId` -> `revision++` ->
 * `Guid.NewGuid` -> `nowMs` -> `AdmitExecution` -> the handler call -> `RememberTerminal`. Written with a different
 * method name and handler per copy, which is what makes it one group rather than one text.
 */
const pipeline = (name, handler) =>
  [
    `    public LocalExecutionReceipt RequestLocal${name}(string requestId, int slot, int targetX, int targetY, string expectedTargetId, long requestedDeadlineMs)`,
    "    {",
    "        if (this.receiptsByRequestId.TryGetValue(requestId, out LocalExecutionReceipt? existing)) return existing;",
    "        this.revision++;",
    '        string executionId = Guid.NewGuid().ToString("N");',
    "        long nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();",
    "        if (this.AdmitExecution(requestId, executionId, requestedDeadlineMs, nowMs, AdmissionActionabilityProfile.General) is LocalExecutionReceipt admissionRejection) return this.RememberTerminal(admissionRejection);",
    `        return this.${handler}(requestId, slot, targetX, targetY, expectedTargetId, requestedDeadlineMs);`,
    "    }",
  ].join("\n");

const copies = (names) => Object.fromEntries(names.map((name) => [`host/src/${name}.cs`, pipeline(name, "Execute")]));

/** A second admission body, different enough to be its own group: what an unrecorded `new` family looks like. */
const otherFamily = (name) =>
  [
    `    public LocalExecutionReceipt RequestLocalClaim${name}(string requestId, int slot, int targetX, int targetY)`,
    "    {",
    "        if (this.receiptsByRequestId.TryGetValue(requestId, out LocalExecutionReceipt? existing)) return existing;",
    "        this.revision++;",
    '        string executionId = Guid.NewGuid().ToString("N");',
    "        long nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();",
    "        return this.Execute(requestId, slot, targetX, targetY, executionId, nowMs);",
    "    }",
  ].join("\n");

/**
 * The other thing the controllers repeat once the eight-step body is folded behind a seam: one method per action
 * sharing the catalogue's envelope, and the one delegation each of them performs. The parameters are one per line
 * because that is how the real partials wrap them, and the method name differs per copy for the same reason the
 * pipeline does - jscpd normalises it, and the envelope is the same envelope either way.
 */
const envelope = (name) =>
  [
    `    public LocalExecutionReceipt RequestLocal${name}(`,
    "        string requestId,",
    "        int slot,",
    "        int targetX,",
    "        int targetY,",
    "        string expectedTargetId,",
    "        long requestedDeadlineMs)",
    "    {",
    "        if (this.AdmitLocalExecution(requestId, requestedDeadlineMs, out string executionId, out long nowMs) is LocalExecutionReceipt admissionRejection) return admissionRejection;",
    "    }",
  ].join("\n");

const envelopes = (names) => Object.fromEntries(names.map((name) => [`host/src/${name}.cs`, envelope(name)]));

/** A pair reading in the shape jscpd writes: the same fragment at two sites. */
const pair = ({ fragment, tokens = 50, first, second }) => ({
  fragment,
  tokens,
  firstFile: { name: first, start: 1 },
  secondFile: { name: second, start: 1 },
});

/**
 * A five-line STRUCTURAL fragment: a body, because that is the population the ratchet holds (THE UNIT). It is written as
 * a body rather than as five anonymous lines so every case below measures the rule the gate actually applies - a floor
 * fragment would be counted and never fail, and asserting "no finding" against one would prove nothing.
 */
const FRAGMENT = [
  "function replay(receipt) {",
  "  const terminal = lookup(receipt);",
  "  if (terminal === null) return playback(receipt);",
  "  return terminal;",
  "}",
].join("\n");

const threeCopies = () =>
  groupClones(
    [
      pair({ fragment: FRAGMENT, first: "host/src/a.ts", second: "host/src/b.ts" }),
      pair({ fragment: FRAGMENT, first: "host/src/a.ts", second: "host/src/c.ts" }),
    ],
    REPO,
  );

test("a site named by several pairs is one group, and one site is counted once", () => {
  const groups = threeCopies();
  assert.deepEqual(
    groups.map((group) => group.hash),
    [groupHash(FRAGMENT)],
    "the three sites are one group, identified by the fragment they all carry",
  );
  assert.deepEqual(
    groups[0].sites.map((site) => site.file),
    ["host/src/a.ts", "host/src/b.ts", "host/src/c.ts"],
  );
  assert.equal(groups[0].tokens, 50);
});

test("a group's identity is the token window, not the spelling of the site that rendered it", () => {
  // The defect this pins: the identity used to be the first site's raw slice, so the copy whose bytes were rendered
  // carried its own method name into the hash - and deleting THAT copy re-keyed the four survivors as a new group.
  const renamed = FRAGMENT.replace("replay", "replayTerminal").replaceAll("receipt", "terminalReceipt");
  assert.equal(
    groupHash(renamed),
    groupHash(FRAGMENT),
    "an identifier is matched by its position, so its spelling is not the group's identity",
  );
  assert.equal(
    groupHash(`// the note one lane left above its copy\n${FRAGMENT}`),
    groupHash(FRAGMENT),
    "a comment is not a token",
  );
  assert.equal(groupHash(FRAGMENT.replaceAll("  ", "    ")), groupHash(FRAGMENT), "whitespace is not a token");
  assert.notEqual(
    groupHash(`${FRAGMENT}\n  extra();`),
    groupHash(FRAGMENT),
    "a longer window is more text, so it is a different group",
  );
  assert.notEqual(
    groupHash(FRAGMENT.replace("return terminal;", 'return "done";')),
    groupHash(FRAGMENT),
    "a literal's text is compared, so it is identity",
  );
});

test("a keyword is a token the matcher compares, so two of its groups never fold into one identity", () => {
  const loop = (head) =>
    [
      `${head} (const entry of entries) {`,
      "  const terminal = lookup(entry);",
      "  if (terminal === null) return playback(entry);",
      "  return terminal;",
      "}",
    ].join("\n");
  assert.notEqual(groupHash(loop("for")), groupHash(loop("while")), "`for` and `while` are different tokens");
  assert.notEqual(groupHash(loop("for")), groupHash(loop("foreach")), "`foreach` is neither of them");
});

test("a site's path is relative to the examined tree, in forward slashes, with no extended-length prefix", () => {
  assert.equal(normaliseSitePath(join(REPO, "host/src/a.ts")), "host/src/a.ts");
  assert.equal(normaliseSitePath("host\\src\\a.ts"), "host/src/a.ts");
  assert.equal(normaliseSitePath(`\\\\?\\${join(REPO, "host\\src\\a.ts")}`), "host/src/a.ts");
});

test("a site reported on its canonical path stays relative to a tree named through a junction", () => {
  const root = mkdtempSync(join(tmpdir(), "gamebuddy-site-path-"));
  const real = join(root, "real");
  const alias = join(root, "alias");
  mkdirSync(join(real, "tools"), { recursive: true });
  writeFileSync(join(real, "tools", "a.mjs"), "export const a = 1;\n");
  symlinkSync(real, alias, process.platform === "win32" ? "junction" : "dir");
  try {
    assert.equal(normaliseSitePath(join(real, "tools", "a.mjs"), alias), "tools/a.mjs");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the group's first line is what a reader recognises, trimmed and capped", () => {
  assert.equal(firstLineOf("\n   if (x) {   \nmore"), "if (x) {");
  assert.ok(firstLineOf("x".repeat(400)).length <= 160);
});

test("the rule is tokens AND sites: 39 tokens everywhere and two sites everywhere are both below it", () => {
  const belowTokens = groupClones(
    [
      pair({ fragment: `${FRAGMENT}\ntail`, tokens: MIN_TOKENS - 1, first: "host/src/a.ts", second: "host/src/b.ts" }),
      pair({ fragment: `${FRAGMENT}\ntail`, tokens: MIN_TOKENS - 1, first: "host/src/a.ts", second: "host/src/c.ts" }),
    ],
    REPO,
  );
  assert.equal(belowTokens[0].sites.length, 3);
  assert.deepEqual(evaluateGroups({ groups: belowTokens, baseline: { groups: [] } }).findings, []);
  const belowSites = evaluateGroups({
    groups: groupClones([pair({ fragment: FRAGMENT, first: "host/src/a.ts", second: "host/src/b.ts" })], REPO),
    baseline: { groups: [] },
  });
  assert.deepEqual(belowSites.findings, []);
  assert.equal(belowSites.counted.length, 0);
});

test("a new group is named with every site and its first line", () => {
  const reading = evaluateGroups({ groups: threeCopies(), baseline: { groups: [] } });
  assert.equal(reading.newGroups, 1);
  assert.equal(reading.findings.length, 1);
  assert.equal(reading.findings[0].code, "clone_group");
  assert.match(
    reading.findings[0].detail,
    /^clone_group:50tokens:3sites: host\/src\/a\.ts:1, host\/src\/b\.ts:1, host\/src\/c\.ts:1 :: function replay\(receipt\) \{$/,
  );
});

test("a baselined group recorded at the same size passes", () => {
  const groups = threeCopies();
  const reading = evaluateGroups({ groups, baseline: baselinePayload(groups) });
  assert.deepEqual(reading.findings, []);
  assert.equal(reading.baselined, 1);
});

test("a baselined group that gained a site is red, naming the site that arrived", () => {
  const baseline = baselinePayload(threeCopies());
  const grown = groupClones(
    [
      pair({ fragment: FRAGMENT, first: "host/src/a.ts", second: "host/src/b.ts" }),
      pair({ fragment: FRAGMENT, first: "host/src/a.ts", second: "host/src/c.ts" }),
      pair({ fragment: FRAGMENT, first: "host/src/a.ts", second: "host/src/d.ts" }),
    ],
    REPO,
  );
  const reading = evaluateGroups({ groups: grown, baseline });
  assert.equal(reading.grown, 1);
  assert.deepEqual(
    reading.findings.map((entry) => entry.code),
    ["clone_group_grew"],
  );
  assert.match(
    reading.findings[0].detail,
    /^clone_group_grew:[0-9a-f]{12}: now 4 sites at 50 tokens, the baseline recorded 3 sites at 50 tokens: /,
  );
  assert.match(reading.findings[0].detail, /host\/src\/d\.ts:1/);
});

test("a baseline written under another rule and recording fewer tokens is named, not silently trusted", () => {
  const groups = threeCopies();
  const baseline = {
    groups: baselinePayload(groups).groups.map((entry) => ({ ...entry, tokens: entry.tokens - 1 })),
  };
  const reading = evaluateGroups({ groups, baseline });
  assert.deepEqual(reading.findings, []);
  assert.deepEqual(
    reading.tokenCountUnstable.map((entry) => `${entry.hash}:${entry.recorded}->${entry.measured}`),
    [`${groupHash(FRAGMENT)}:49->50`],
  );
});

test("a recorded token count the tree does not reproduce is named, because the fragment is the same bytes", () => {
  // The measurement itself is the defect: `tokens` is the run each PAIR matched inside the fragment, and grouping keeps
  // the maximum, so a group whose text is identical can read 91 in the record and 97 in the tree. On this tree 100 of
  // 2191 fragment groups carry more than one pair count. A monotone ratchet cannot hold a number like that.
  const groups = threeCopies();
  const baseline = {
    groups: baselinePayload(groups).groups.map((entry) => ({ ...entry, tokens: entry.tokens - 6 })),
  };
  const reading = evaluateGroups({ groups, baseline });
  assert.deepEqual(reading.findings, []);
  assert.equal(reading.grown, 0);
  assert.deepEqual(reading.tokenCountUnstable, [{ hash: groupHash(FRAGMENT), recorded: 44, measured: 50, sites: 3 }]);
  assert.match(censusLine(reading), / · token_count_unstable 1$/);
  assert.match(
    tokenCountLine(reading.tokenCountUnstable[0]),
    /^ {2}token_count_unstable:[0-9a-f]{12}: 44 -> 50 tokens at 3 sites/,
  );
  assert.deepEqual(baselineWriteRefusal({ reading, creating: false }), []);
});

test("a longer block at the same sites is a new group, so nothing longer can ride an old record", () => {
  // What the token count used to stand guard over, and what the hash already does: more copied text moves the fragment's
  // end line, so it arrives as an unrecorded group beside a stale entry - never as a moved number on the old one.
  const longer = `${FRAGMENT}\nline six\nline seven`;
  const groups = groupClones(
    [
      pair({ fragment: longer, first: "host/src/a.ts", second: "host/src/b.ts" }),
      pair({ fragment: longer, first: "host/src/a.ts", second: "host/src/c.ts" }),
    ],
    REPO,
  );
  const reading = evaluateGroups({ groups, baseline: baselinePayload(threeCopies()) });
  assert.deepEqual(reading.findings.map((entry) => entry.code).sort(), ["clone_group", "stale_clone_baseline"]);
  assert.equal(reading.tokenCountUnstable.length, 0);
});

test("a baselined group that lost a site is red as stale, so the baseline can only shrink", () => {
  const four = groupClones(
    [
      pair({ fragment: FRAGMENT, first: "host/src/a.ts", second: "host/src/b.ts" }),
      pair({ fragment: FRAGMENT, first: "host/src/a.ts", second: "host/src/c.ts" }),
      pair({ fragment: FRAGMENT, first: "host/src/a.ts", second: "host/src/d.ts" }),
    ],
    REPO,
  );
  const reading = evaluateGroups({ groups: threeCopies(), baseline: baselinePayload(four) });
  assert.equal(reading.stale, 1);
  assert.match(
    reading.findings[0].detail,
    /^stale_clone_baseline:[0-9a-f]{12}: the baseline recorded 4 sites at 50 tokens, the tree now has 3 at 50 tokens/,
  );
});

test("a group that vanished entirely is named by its hash", () => {
  const reading = evaluateGroups({ groups: [], baseline: baselinePayload(threeCopies()) });
  assert.equal(reading.findings[0].code, "stale_clone_baseline");
  assert.match(reading.findings[0].detail, new RegExp(`^stale_clone_baseline:${groupHash(FRAGMENT)}: `));
});

test("a config naming another population is red for every field that disagrees", () => {
  const disagreements = configDisagreements({
    config: { path: ["host/src"], format: ["javascript"], ignore: [], minTokens: 50, minLines: 3 },
  });
  assert.deepEqual(
    disagreements.map((entry) => entry.field),
    ["path", "format", "ignore", "minTokens", "minLines"],
  );
});

test("the repository's own jscpd.json agrees with this gate", () => {
  const config = JSON.parse(readFileSync(join(REPO, "jscpd.json"), "utf8"));
  assert.deepEqual(configDisagreements({ config }), []);
});

test("a first baseline records the tree, and every later write refuses to record a new or grown group", () => {
  const groups = threeCopies();
  const reading = evaluateGroups({ groups, baseline: { groups: [] } });
  assert.deepEqual(baselineWriteRefusal({ reading, creating: true }), []);
  assert.deepEqual(
    baselineWriteRefusal({ reading, creating: false }).map((entry) => entry.code),
    ["clone_group"],
  );
  const shrunk = evaluateGroups({ groups, baseline: baselinePayload(threeCopies()) });
  assert.deepEqual(baselineWriteRefusal({ reading: shrunk, creating: false }), []);
});

test("the baseline serialises one group per line and parses back to the same groups", () => {
  const payload = baselinePayload(threeCopies());
  const text = serialiseBaseline(payload);
  assert.equal(text.trimEnd().split("\n").length, payload.groups.length + 4);
  assert.deepEqual(JSON.parse(text), payload);
});

test("three real copies are one group on jscpd's own report", () => {
  const { root, trees, formats } = workspace(copies(["Alpha", "Bravo", "Charlie"]));
  const reading = checkCodeDuplication({ root, trees, formats, baseline: { groups: [] } });
  assert.equal(reading.status, "failed");
  assert.equal(reading.examined, 3);
  assert.equal(reading.counted.length, 1);
  assert.match(
    reading.findings[0].detail,
    /^clone_group:\d+tokens:3sites: host\/src\/Alpha\.cs:\d+, host\/src\/Bravo\.cs:\d+, host\/src\/Charlie\.cs:\d+ :: /,
  );
  assert.match(reading.findings[0].detail, /RequestLocal|receiptsByRequestId/);
});

test("the same tree passes once its group is baselined, and a fourth copy is red on the same group", () => {
  const { root, trees, formats } = workspace(copies(["Alpha", "Bravo", "Charlie"]));
  const baseline = baselinePayload(checkCodeDuplication({ root, trees, formats, baseline: { groups: [] } }).counted);
  assert.equal(checkCodeDuplication({ root, trees, formats, baseline }).status, "passed");

  writeFileSync(join(root, "host/src/Delta.cs"), pipeline("Delta", "Execute"), "utf8");
  git(root, ["add", "host/src/Delta.cs"]);
  const grown = checkCodeDuplication({ root, trees, formats, baseline });
  assert.equal(grown.status, "failed");
  assert.deepEqual(
    grown.findings.map((entry) => entry.code),
    ["clone_group_grew"],
  );
  assert.match(grown.findings[0].detail, /host\/src\/Delta\.cs:\d+/);
  const groups = groupClones(runJscpd({ root, trees, formats }).report.duplicates, root);
  assert.deepEqual(
    groups.map((group) => group.sites.length),
    [4],
    "Delta joined the baselined group: one group, now four copies",
  );
});

test("a fourth copy in the worktree but not in the index is reported, and only counts once staged", () => {
  const { root, trees, formats } = workspace(copies(["Alpha", "Bravo", "Charlie"]));
  const baseline = baselinePayload(checkCodeDuplication({ root, trees, formats, baseline: { groups: [] } }).counted);
  writeFileSync(join(root, "host/src/Delta.cs"), pipeline("Delta", "Execute"), "utf8");

  // The defect this pins: a lane's half-written file used to join a baselined group and redden somebody else's ratchet
  // against a tree no commit contains. It is now outside the population, and the reading says how many files it dropped.
  const untracked = checkCodeDuplication({ root, trees, formats, baseline });
  assert.equal(untracked.status, "passed");
  assert.equal(untracked.untrackedNotCounted, 1);
  assert.match(censusLine(untracked), / · untracked_not_counted 1$/);

  git(root, ["add", "host/src/Delta.cs"]);
  const staged = checkCodeDuplication({ root, trees, formats, baseline });
  assert.equal(staged.status, "failed");
  assert.equal(staged.untrackedNotCounted, 0);
  assert.deepEqual(
    staged.findings.map((entry) => entry.code),
    ["clone_group_grew"],
  );
  assert.match(staged.findings[0].detail, /host\/src\/Delta\.cs:\d+/);
});

test("an index git cannot read is an error, never an empty untracked set", () => {
  const reading = untrackedSources({ root: REPO, spawn: () => ({ status: 128 }) });
  assert.match(reading.error, /^git_index_unreadable:/);
  assert.equal(reading.files, undefined);
});

test("two copies left behind are a stale baseline entry, not a pass", () => {
  const { root, trees, formats } = workspace(copies(["Alpha", "Bravo", "Charlie"]));
  const baseline = baselinePayload(checkCodeDuplication({ root, trees, formats, baseline: { groups: [] } }).counted);
  rmSync(join(root, "host/src/Charlie.cs"));
  const reading = checkCodeDuplication({ root, trees, formats, baseline });
  assert.equal(reading.status, "failed");
  assert.deepEqual(
    reading.findings.map((entry) => entry.code),
    ["stale_clone_baseline"],
  );
});

test("a tree with no source file is blocked rather than green", () => {
  const { root, trees, formats } = workspace({});
  const reading = checkCodeDuplication({ root, trees, formats, baseline: { groups: [] } });
  assert.equal(reading.status, "blocked");
  assert.equal(reading.reason, "code_duplication_examined_no_files");
  assert.equal(reading.examined, 0);
});

test("a declared format the tree has no files for is blocked, naming the format", () => {
  const { root, trees } = workspace(copies(["Alpha", "Bravo", "Charlie"]), { formats: ["csharp", "typescript"] });
  const reading = checkCodeDuplication({ root, trees, formats: ["csharp", "typescript"], baseline: { groups: [] } });
  assert.equal(reading.status, "blocked");
  assert.equal(reading.reason, "format_examined_no_files:typescript");
});
test("the façade reader takes an envelope and its one delegation, and refuses a body with anything in it", () => {
  assert.equal(isFacadeOnly(envelope("CollectBuildingChestOutput")), true);
  assert.equal(isFacadeOnly(envelope("ClearCask")), true);
  assert.equal(isFacadeOnly(pipeline("CollectCrate", "Execute")), false);
});

test("a head whose only statement is one admission guard reads as a façade, inline lookup or seam call alike", () => {
  const head = (guard) =>
    [
      "    public LocalExecutionReceipt RequestLocalWaterCrop(string requestId, long requestedDeadlineMs)",
      "    {",
      guard,
      "            return existing;",
    ].join("\n");
  // The rule cannot tell a guarded lookup from a guarded seam call, and this pins that known release: it is safe
  // because the family the gate exists for is five statements (lookup, revision++, Guid, nowMs, guard), not one.
  const lookup = head(
    "        if (this.receiptsByRequestId.TryGetValue(requestId, out LocalExecutionReceipt? existing))",
  );
  assert.equal(isFacadeOnly(lookup), true);
  assert.equal(
    isFacadeOnly(
      head(
        "        if (this.AdmitLocalExecution(requestId, requestedDeadlineMs, out LocalExecutionReceipt? existing))",
      ),
    ),
    true,
  );
  assert.equal(isFacadeOnly(`${lookup}\n        this.revision++;`), false);
});

test("a fragment that opens inside a body is never a façade, whatever it declares", () => {
  assert.equal(
    isFacadeOnly("if (this.AdmitLocalExecution(requestId) is LocalExecutionReceipt refusal) return refusal;"),
    false,
  );
  assert.equal(
    isFacadeOnly(
      [
        '        string executionId = Guid.NewGuid().ToString("N");',
        "        long nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();",
      ].join("\n"),
    ),
    false,
  );
});

test("a declaration that names a value is a statement, so a repeated object literal stays duplication", () => {
  const literal = (key) =>
    [
      "    {",
      '      status: "running",',
      `      ${key}: value.${key} as string,`,
      "      ...variantFields,",
      "      observation: common.observation,",
    ].join("\n");
  assert.equal(isFacadeOnly(literal("idempotencyKey")), false);
});

test("the façade case: one envelope at three sites passes, is counted, and is named by its hash", () => {
  const { root, trees, formats } = workspace(envelopes(["Alpha", "Bravo", "Charlie"]));
  const reading = checkCodeDuplication({ root, trees, formats, baseline: { groups: [] } });
  assert.equal(reading.status, "passed");
  assert.equal(reading.counted.length, 1);
  assert.equal(reading.duplication.length, 0);
  assert.equal(reading.facade.length, 1);
  assert.deepEqual(reading.findings, []);
  assert.match(
    censusLine(reading),
    /^files examined 3 · clone groups 1 · of which facade-only 1 · syntax-floor 0 \(0 sites\) · duplication 0 \(0 sites\) · new 0 · grown 0 · baselined 0$/,
  );
  assert.match(
    facadeLine(reading.facade[0]),
    /^ {2}facade-only:[0-9a-f]{12}: 3 sites at \d+ tokens :: host\/src\/Alpha\.cs:\d+, host\/src\/Bravo\.cs:\d+, host\/src\/Charlie\.cs:\d+ :: public LocalExecutionReceipt RequestLocal/,
  );
});

test("the real case: a 45-token admission preamble beside the envelope is named as duplication, not façade", () => {
  const mixed = (name) => `${envelope(name)}\n\n${pipeline(name, "Execute")}`;
  const { root, trees, formats } = workspace(
    Object.fromEntries(["Alpha", "Bravo", "Charlie"].map((name) => [`host/src/${name}.cs`, mixed(name)])),
  );
  const reading = checkCodeDuplication({ root, trees, formats, baseline: { groups: [] } });
  assert.equal(reading.status, "failed");
  assert.ok(reading.duplication.length >= 1, "the preamble is duplication");
  assert.ok(reading.facade.length >= 1, "the envelope is still a façade beside it");
  const preamble = reading.duplication.find((group) => group.fragment.includes("receiptsByRequestId.TryGetValue"));
  assert.ok(preamble !== undefined, "the lookup is in the duplication population, not the façade one");
  assert.ok(preamble.tokens >= 45);
  assert.ok(!reading.facade.some((group) => group.hash === preamble.hash));
  assert.match(
    reading.findings.map((entry) => entry.detail).join("\n"),
    /clone_group:\d+tokens:3sites: .*:: (if \(this\.receiptsByRequestId\.TryGetValue|public LocalExecutionReceipt)/,
  );
});

test("a baseline that records a façade group is reclassified, not called stale", () => {
  const { root, trees, formats } = workspace(envelopes(["Alpha", "Bravo", "Charlie"]));
  const facade = checkCodeDuplication({ root, trees, formats, baseline: { groups: [] } }).facade;
  const reading = checkCodeDuplication({ root, trees, formats, baseline: baselinePayload(facade) });
  assert.equal(reading.status, "failed");
  assert.equal(reading.reclassified, 1);
  assert.equal(reading.stale, 0);
  assert.deepEqual(
    reading.findings.map((entry) => entry.code),
    ["facade_only_clone_baselined"],
  );
  assert.match(reading.findings[0].detail, /^facade_only_clone_baselined:[0-9a-f]{12}: the baseline records 3 sites/);
  assert.match(censusLine(reading), /reclassified 1$/);
});

test("--write-baseline records the duplication population, so a façade needs no entry and gets none", () => {
  const mixed = (name) => `${envelope(name)}\n\n${pipeline(name, "Execute")}`;
  const { root, trees, formats } = workspace(
    Object.fromEntries(["Alpha", "Bravo", "Charlie"].map((name) => [`host/src/${name}.cs`, mixed(name)])),
  );
  const reading = checkCodeDuplication({ root, trees, formats, baseline: { groups: [] } });
  const payload = baselinePayload(reading.duplication);
  assert.equal(payload.groups.length, reading.duplication.length);
  assert.ok(payload.groups.every((entry) => reading.duplication.some((group) => group.hash === entry.hash)));
  assert.ok(payload.groups.every((entry) => !reading.facade.some((group) => group.hash === entry.hash)));
});

/** Four sites of one text: the reading a baseline records before a lane removes one of the copies. */
const fourCopies = () =>
  groupClones(
    [
      pair({ fragment: FRAGMENT, first: "host/src/a.ts", second: "host/src/b.ts" }),
      pair({ fragment: FRAGMENT, first: "host/src/a.ts", second: "host/src/c.ts" }),
      pair({ fragment: FRAGMENT, first: "host/src/a.ts", second: "host/src/d.ts" }),
    ],
    REPO,
  );

test("--record-shrinks lowers a shrunken entry onto the sites the tree still has", () => {
  const baseline = baselinePayload(fourCopies());
  const reading = evaluateGroups({ groups: threeCopies(), baseline });
  assert.equal(reading.stale, 1);
  const outcome = recordShrinks({ reading, baseline });
  assert.deepEqual(outcome.removed, []);
  assert.deepEqual(outcome.lowered, [groupHash(FRAGMENT)]);
  assert.deepEqual(
    outcome.payload.groups.map((entry) => entry.sites.length),
    [3],
  );
  assert.equal(outcome.payload.groups[0].tokens, 50, "a shrink never moves the recorded token count");
  assert.deepEqual(outcome.after.findings, [], "the recorded shrink leaves nothing to report");
  assert.equal(outcome.after.baselined, 1);
});

test("--record-shrinks leaves a grown group byte-identical, so the growth is never banked", () => {
  const baseline = baselinePayload(threeCopies());
  const reading = evaluateGroups({ groups: fourCopies(), baseline });
  assert.equal(reading.grown, 1);
  const outcome = recordShrinks({ reading, baseline });
  assert.deepEqual(outcome.payload.groups, baseline.groups);
  assert.deepEqual([outcome.removed, outcome.lowered], [[], []]);
  assert.equal(outcome.after.grown, 1);
  assert.match(outcome.after.findings[0].detail, /^clone_group_grew:/);
});

test("--record-shrinks deletes an entry whose group left the tree, and no later run puts it back", () => {
  const baseline = baselinePayload(threeCopies());
  const reading = evaluateGroups({ groups: [], baseline });
  assert.equal(reading.stale, 1);
  const outcome = recordShrinks({ reading, baseline });
  assert.deepEqual(outcome.removed, [groupHash(FRAGMENT)]);
  assert.deepEqual(outcome.payload.groups, []);
  assert.deepEqual(outcome.after.findings, []);
});

test("--record-shrinks adds nothing for a group the baseline does not record, and the run after does not either", () => {
  const groups = threeCopies();
  const audited = { groups: [] };
  const outcome = recordShrinks({ reading: evaluateGroups({ groups, baseline: audited }), baseline: audited });
  assert.deepEqual(outcome.payload.groups, []);
  assert.equal(outcome.after.newGroups, 1);
  const again = recordShrinks({
    reading: evaluateGroups({ groups, baseline: outcome.payload }),
    baseline: outcome.payload,
  });
  assert.deepEqual(again.payload.groups, []);
});

test("--record-shrinks refuses without a baseline to shrink, where --write-baseline may create one", () => {
  const reading = evaluateGroups({ groups: threeCopies(), baseline: null });
  assert.match(
    recordShrinks({ reading, baseline: null }).refused,
    /^baseline_shrink_refused: there is no tools\/duplicate-code-baseline\.json to shrink/,
  );
  const blocked = recordShrinks({ reading: { ...reading, counted: undefined }, baseline: { groups: [] } });
  assert.match(blocked.refused, /^baseline_shrink_refused: the reading is blocked/);
  assert.deepEqual(baselineWriteRefusal({ reading, creating: true }), [], "--write-baseline keeps the first write");
  assert.equal(readBaseline({ root: workspace({}).root }), null, "no file reads as no baseline, not an empty one");
});

test("a real shrink recorded against jscpd's report turns the same tree green, adding nothing", () => {
  const { root, trees, formats } = workspace(copies(["Alpha", "Bravo", "Charlie", "Delta"]));
  const baseline = baselinePayload(checkCodeDuplication({ root, trees, formats, baseline: null }).duplication);
  assert.equal(baseline.groups.length, 1);
  assert.equal(baseline.groups[0].sites.length, 4);

  rmSync(join(root, "host/src/Delta.cs"));
  const shrunk = checkCodeDuplication({ root, trees, formats, baseline });
  assert.deepEqual(
    shrunk.findings.map((entry) => entry.code),
    ["stale_clone_baseline"],
  );
  const outcome = recordShrinks({ reading: shrunk, baseline });
  assert.deepEqual(outcome.lowered, [baseline.groups[0].hash]);
  assert.deepEqual(outcome.removed, []);

  const after = checkCodeDuplication({ root, trees, formats, baseline: outcome.payload });
  assert.equal(after.status, "passed");
  assert.equal(after.stale, 0);
  assert.equal(after.duplication.length, 1);
});

test("a group that loses the site its bytes were rendered from is the same group, not a new one", () => {
  // The defect, measured on the real tree: a five-site group lost one site and the gate read `new 1` - because the
  // identity was that site's raw slice, and the surviving copies spelled another method name. A commit that removed a
  // copy could not get past the ratchet at all: the new group refused --write-baseline and there was nothing to lower.
  const { root, trees, formats } = workspace(copies(["Alpha", "Bravo", "Charlie", "Delta", "Echo"]));
  const baseline = baselinePayload(checkCodeDuplication({ root, trees, formats, baseline: null }).duplication);
  assert.equal(baseline.groups.length, 1);
  assert.equal(baseline.groups[0].sites.length, 5);

  rmSync(join(root, "host/src/Alpha.cs"));
  const shrunk = checkCodeDuplication({ root, trees, formats, baseline });
  assert.equal(shrunk.newGroups, 0, "the four survivors are the recorded group, not a fifth family");
  assert.deepEqual(
    shrunk.findings.map((entry) => entry.code),
    ["stale_clone_baseline"],
    "a shrink is a record to lower, never a new copy",
  );
  assert.equal(shrunk.findings[0].hash, baseline.groups[0].hash);

  // Both writes the ratchet offers can follow the shrink, which is the whole point: neither is refused.
  assert.deepEqual(baselineWriteRefusal({ reading: shrunk, creating: false }), []);
  const outcome = recordShrinks({ reading: shrunk, baseline });
  assert.deepEqual([outcome.removed, outcome.lowered], [[], [baseline.groups[0].hash]]);
  assert.deepEqual(
    outcome.payload.groups.map((entry) => entry.sites.length),
    [4],
  );
  assert.deepEqual(outcome.after.findings, []);
});

test("a copy that lands at the site the window would be rendered from is the same group, and it grew", () => {
  const { root, trees, formats } = workspace(copies(["Alpha", "Bravo", "Charlie"]));
  const baseline = baselinePayload(checkCodeDuplication({ root, trees, formats, baseline: null }).duplication);

  // `Aardvark` sorts before the site the scanner renders the fragment from, so this is the copy that used to arrive as
  // a NEW group beside a stale entry - which read as "a new family" and hid the growth it actually was.
  writeFileSync(join(root, "host/src/Aardvark.cs"), copies(["Aardvark"])["host/src/Aardvark.cs"], "utf8");
  git(root, ["add", "host/src/Aardvark.cs"]);
  const grown = checkCodeDuplication({ root, trees, formats, baseline });
  assert.deepEqual(
    grown.findings.map((entry) => entry.code),
    ["clone_group_grew"],
    "one group that grew, not a new group beside a stale entry",
  );
  assert.equal(grown.findings[0].hash, baseline.groups[0].hash);
  assert.match(grown.findings[0].detail, /now 4 sites/);
  assert.match(grown.findings[0].detail, /host\/src\/Aardvark\.cs:\d+/);
  assert.deepEqual(
    baselineWriteRefusal({ reading: grown, creating: false }).map((entry) => entry.code),
    ["clone_group_grew"],
    "the growth is still refused, because a group that gains a site is never recorded",
  );
});

/** A site in the native-local smoke-runner family, spelled as the family's own gate derives it. */
const runnerSite = (name) => `tools/run-stardew-native-local-player-${name}-smoke.mjs`;

/**
 * A second body, so a runner group and a host group are two groups rather than one text: it has to be STRUCTURAL too, or
 * the debt line would be measuring the floor (THE UNIT).
 */
const RUNNER_FRAGMENT = [
  "async function runSmoke(client, receipts) {",
  "  const accepted = await submit(client, receipts);",
  '  if (accepted.state !== "accepted") throw new Error("not_accepted");',
  "  return waitForTerminal(receipts, accepted);",
  "}",
].join("\n");

/** One recorded group at three runner sites: the debt the L1 extraction is retiring. */
const runnerCopies = () =>
  groupClones(
    [
      pair({ fragment: RUNNER_FRAGMENT, first: runnerSite("alpha"), second: runnerSite("bravo") }),
      pair({ fragment: RUNNER_FRAGMENT, first: runnerSite("alpha"), second: runnerSite("charlie") }),
    ],
    REPO,
  );

test("the debt line counts the recorded groups, their sites, and the runner share in one unit", () => {
  const groups = [...runnerCopies(), ...threeCopies()];
  const reading = evaluateGroups({ groups, baseline: baselinePayload(groups) });
  assert.deepEqual(reading.findings, []);
  assert.equal(reading.debt.groups, reading.baselined, "the debt population and `baselined` are one number");
  assert.deepEqual(reading.debt, { groups: 2, sites: 6, runnerGroups: 1, runnerSites: 3 });
  assert.equal(debtLine(reading), "debt: 2 groups · 6 sites · of which runners 1 groups / 3 sites");
});

test("debt counts what the baseline records, so an unrecorded tree full of clones has none", () => {
  // The falsifier for reading the line as a verdict: these two groups are real duplication and both are `new`, which is
  // the finding - the debt line says only what the ratchet is already carrying.
  const reading = evaluateGroups({ groups: [...runnerCopies(), ...threeCopies()], baseline: { groups: [] } });
  assert.equal(reading.newGroups, 2);
  assert.equal(debtLine(reading), "debt: 0 groups · 0 sites · of which runners 0 groups / 0 sites");
});

test("a group is runner debt when any of its sites is a runner, and only its runner sites are counted", () => {
  const shared = groupClones(
    [
      pair({ fragment: FRAGMENT, first: runnerSite("delta"), second: "host/src/a.ts" }),
      pair({ fragment: FRAGMENT, first: runnerSite("delta"), second: "host/src/b.ts" }),
    ],
    REPO,
  );
  const mixed = evaluateGroups({ groups: shared, baseline: baselinePayload(shared) });
  assert.equal(debtLine(mixed), "debt: 1 groups · 3 sites · of which runners 1 groups / 1 sites");
  const hostOnly = evaluateGroups({ groups: threeCopies(), baseline: baselinePayload(threeCopies()) });
  assert.equal(debtLine(hostOnly), "debt: 1 groups · 3 sites · of which runners 0 groups / 0 sites");
});

test("a blocked reading has no debt to report, and says so instead of printing zero", () => {
  assert.equal(
    debtLine({ status: "blocked", reason: "code_duplication_examined_no_files" }),
    "debt: not measured · code_duplication_examined_no_files",
  );
});

test("the runner predicate is the family's own population, and the template is not in it", () => {
  // Derived, not remembered: every file the scaffold gate scans is attributed here, and the module the migration extracts
  // INTO is not a runner - so a runner added or renamed tomorrow needs no edit in this gate.
  const runners = runnerFiles({ root: REPO });
  assert.ok(runners.length > 0, `the family has members: ${runners.length}`);
  assert.equal(new Set(runners).size, runners.length, "every runner appears once in the population");
  assert.ok(
    runners.every((file) => isRunnerSite(file)),
    "every runner `check-native-local-runner-scaffold.mjs` scans is attributed by this gate",
  );
  for (const file of runners) assert.ok(RUNNER_FILE.test(basename(file)), `${file} is a runner by the family's rule`);
  assert.equal(isRunnerSite("tools/lib/native-local-runner-primitives.mjs"), false);
  assert.equal(isRunnerSite("host/src/run-stardew-native-local-player-x-smoke.mjs"), false);
  assert.equal(isRunnerSite("gates/arch/check-code-duplication.mjs"), false);
});

/**
 * A throwaway tree shaped like this repository: every declared source tree exists (jscpd fails on a path that is not
 * there - `path does not exist: gates` was this fixture's own red until the markers below were derived from
 * `SOURCE_TREES` rather than hand-listed), and each tokenised format has one file of its own, because the CLI reads the
 * real `SOURCE_TREES`/`FORMATS` and a format with no file is a blocked reading rather than a small one. They are twelve
 * lines because jscpd does not count a shorter file as a source at all, and they share no shape with each other or with
 * the families under test.
 */
const repoShaped = (files) =>
  workspace(
    {
      ...files,
      "host/src/anchor.ts": [
        "interface AnchorShape {",
        "  width: number;",
        "  label: string;",
        "}",
        "",
        "export function anchorWidth(shape: AnchorShape): number {",
        "  const doubled = shape.width * 2;",
        "  const labelled = shape.label.trim();",
        "  if (labelled.length === 0) return doubled;",
        "  const weight = labelled.length > 3 ? 3 : 1;",
        "  return doubled + weight;",
        "}",
        "",
      ].join("\n"),
      "tools/anchor.mjs": [
        "const anchorLevels = new Map();",
        "export function recordAnchor(name, value) {",
        "  const previous = anchorLevels.get(name);",
        "  if (previous !== undefined) return previous;",
        "  const next = Math.max(0, Number(value));",
        "  anchorLevels.set(name, next);",
        "  for (const key of anchorLevels.keys())",
        "    if (key.startsWith('_')) anchorLevels.delete(key);",
        "  return anchorLevels.get(name);",
        "}",
        "export const anchorNames = () => [...anchorLevels.keys()].sort();",
        "export default anchorLevels;",
        "",
      ].join("\n"),
      ...Object.fromEntries(SOURCE_TREES.map((tree) => [`${tree}/anchor.md`, "# anchor\n"])),
    },
    { trees: SOURCE_TREES, formats: FORMATS },
  );

/** The gate's own CLI over a throwaway tree - the door `--root` exists for. */
const cli = (root, ...args) =>
  spawnSync(process.execPath, [GATE, "--root", root, ...args], { encoding: "utf8", timeout: 300_000 });

/**
 * Everything staged, then committed. Attribution reads `git log`, so a fixture that wants one has to have a commit -
 * with an identity given on the command line, because a throwaway tree has no configuration of its own.
 */
const commitAll = (root, message = "fixture: the tree the gate reads") =>
  execFileSync(
    "git",
    [
      "-c",
      "user.email=gate@example.invalid",
      "-c",
      "user.name=gate",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-m",
      message,
    ],
    { cwd: root, stdio: "ignore" },
  );

const baselineFileOf = (root) => join(root, "tools/duplicate-code-baseline.json");

test("--write-baseline refuses a grown group and leaves the baseline byte-identical", () => {
  const { root } = repoShaped(copies(["Alpha", "Bravo", "Charlie"]));

  const created = cli(root, "--write-baseline");
  assert.equal(created.status, 0, created.stdout);
  assert.match(created.stdout, /baseline_created: 1 group\(s\) -> tools\/duplicate-code-baseline\.json/);
  const recorded = readFileSync(baselineFileOf(root), "utf8");

  const green = cli(root);
  assert.equal(green.status, 0, green.stdout);
  assert.match(green.stdout, /^debt: 1 groups · 3 sites · of which runners 0 groups \/ 0 sites$/m);

  // A fourth copy lands and is staged, so it is inside the population the gate measures.
  writeFileSync(join(root, "host/src/Delta.cs"), pipeline("Delta", "Execute"), "utf8");
  git(root, ["add", "host/src/Delta.cs"]);
  const grew = cli(root);
  assert.equal(grew.status, 1, grew.stdout);
  assert.match(grew.stdout, /clone_group_grew:[0-9a-f]{12}: now 4 sites at \d+ tokens, the baseline recorded 3 sites/);

  // The claim this refutes: that `--write-baseline` is how new duplication gets packed into the record.
  const refused = cli(root, "--write-baseline");
  assert.equal(refused.status, 1, refused.stdout);
  assert.match(
    refused.stdout,
    /baseline_write_refused: 1 group\(s\) are new or grew - the baseline may only record a shrink/,
  );
  assert.equal(
    readFileSync(baselineFileOf(root), "utf8"),
    recorded,
    "a refused write leaves the baseline byte-identical",
  );

  // The other direction: the refusal is a condition on the tree, not a refusal to write. With the fifth copy gone the same
  // file records again - and records the same tree, so the write is not drifting the record either.
  rmSync(join(root, "host/src/Delta.cs"));
  git(root, ["rm", "-q", "--cached", "host/src/Delta.cs"]);
  const written = cli(root, "--write-baseline");
  assert.equal(written.status, 0, written.stdout);
  assert.match(written.stdout, /baseline_written: 1 group\(s\)/);
  assert.equal(readFileSync(baselineFileOf(root), "utf8"), recorded, "the written tree is the tree already recorded");
});

test("--write-baseline still refuses an unrecorded group, and still creates the first baseline", () => {
  const { root } = repoShaped(copies(["Alpha", "Bravo", "Charlie"]));
  const noBaseline = cli(root);
  assert.equal(noBaseline.status, 1, noBaseline.stdout);
  assert.match(noBaseline.stdout, /^debt: 0 groups · 0 sites · of which runners 0 groups \/ 0 sites$/m);
  assert.match(noBaseline.stdout, /clone_group:\d+tokens:3sites: host\/src\/Alpha\.cs:\d+/);

  assert.equal(existsSync(baselineFileOf(root)), false, "a read run writes nothing");
  const created = cli(root, "--write-baseline");
  assert.equal(created.status, 0, created.stdout);
  assert.match(created.stdout, /baseline_created: 1 group\(s\)/);
  assert.equal(existsSync(baselineFileOf(root)), true);

  // A family the record has never seen is `new`, and `new` is refused however large the count is.
  const recorded = readFileSync(baselineFileOf(root), "utf8");
  for (const name of ["Echo", "Foxtrot", "Golf"])
    writeFileSync(join(root, `host/src/${name}.cs`), otherFamily(name), "utf8");
  git(root, ["add", "host/src"]);
  const refused = cli(root, "--write-baseline");
  assert.equal(refused.status, 1, refused.stdout);
  assert.match(refused.stdout, /baseline_write_refused: [1-9]\d* group\(s\) are new or grew/);
  assert.equal(readFileSync(baselineFileOf(root), "utf8"), recorded, "an unrecorded group is never banked");
});

test("--record-shrinks measures the index, and refuses a source change the index does not hold", () => {
  const { root } = repoShaped(copies(["Alpha", "Bravo", "Charlie"]));
  const created = cli(root, "--write-baseline");
  assert.equal(created.status, 0, created.stdout);
  assert.match(created.stdout, /measured the index \(this is the tree a commit carries\)/u);
  const recorded = readFileSync(baselineFileOf(root), "utf8");

  // A TEST file is outside the population, so an unstaged one refuses nothing: the refusal is about the paths the scanner
  // reads, not about every unstaged file - a shared checkout is full of those, and refusing on them is how a command
  // teaches its author to reach for `--no-verify`.
  writeFileSync(join(root, "host/src/Delta.test.cs"), pipeline("Delta", "Execute"), "utf8");
  const unaffected = cli(root, "--record-shrinks");
  assert.equal(unaffected.status, 0, unaffected.stdout);
  assert.doesNotMatch(unaffected.stdout, /baseline_would_record_uncommitted_measurements/u);

  // A SOURCE file is inside it: the record would describe bytes no commit carries, and the refusal names it.
  writeFileSync(join(root, "host/src/Delta.cs"), pipeline("Delta", "Execute"), "utf8");
  const refused = cli(root, "--record-shrinks");
  assert.equal(refused.status, 1, refused.stdout);
  assert.match(refused.stdout, /baseline_would_record_uncommitted_measurements:host\/src\/Delta\.cs/u);
  assert.equal(readFileSync(baselineFileOf(root), "utf8"), recorded, "a refused recording writes nothing");

  // Staged, the same bytes ARE measured - and the fourth copy is then the growth it is, refused by its own name.
  git(root, ["add", "host/src/Delta.cs"]);
  const grown = cli(root, "--write-baseline");
  assert.equal(grown.status, 1, grown.stdout);
  assert.match(grown.stdout, /baseline_write_refused: 1 group\(s\) are new or grew/u);
  assert.equal(readFileSync(baselineFileOf(root), "utf8"), recorded, "and the growth is never banked either");
});

test("the CLI's --record-shrinks lowers what the index holds, and writes the record the author stages", () => {
  const { root } = repoShaped(copies(["Alpha", "Bravo", "Charlie"]));
  assert.equal(cli(root, "--write-baseline").status, 0);
  assert.deepEqual(
    readBaseline({ root }).groups.map((entry) => entry.sites.length),
    [3],
  );

  // One copy removed from BOTH trees: the index holds the two sites a commit would carry, so the entry has no group left.
  rmSync(join(root, "host/src/Charlie.cs"));
  git(root, ["rm", "-q", "--cached", "host/src/Charlie.cs"]);
  const lowered = cli(root, "--record-shrinks");
  assert.equal(lowered.status, 0, lowered.stdout);
  assert.match(lowered.stdout, /shrinks recorded: 1 · removed 1 · nothing added/u);
  assert.deepEqual(readBaseline({ root }).groups, [], "the record the author stages is the one the index justifies");
  const green = cli(root);
  assert.equal(green.status, 0, green.stdout);
});

test("the debt site count moves by the copies that moved, which is the unit it claims to be", () => {
  // Four recorded sites, then one copy deleted: the number falls by ONE, and the record is stale until the shrink is
  // recorded - so a reader subtracting what they removed can tell the shrink apart from a token count that drifted.
  const four = groupClones(
    [
      pair({ fragment: FRAGMENT, first: "host/src/a.ts", second: "host/src/b.ts" }),
      pair({ fragment: FRAGMENT, first: "host/src/a.ts", second: "host/src/c.ts" }),
      pair({ fragment: FRAGMENT, first: "host/src/a.ts", second: "host/src/d.ts" }),
    ],
    REPO,
  );
  const baseline = baselinePayload(four);
  const before = evaluateGroups({ groups: four, baseline });
  assert.equal(before.debt.sites, 4);
  const after = evaluateGroups({ groups: threeCopies(), baseline });
  assert.equal(after.debt.sites, 3);
  assert.equal(after.stale, 1, "the record still says four sites, so the shrink has to be recorded");

  // One copy further and the group is below the rule: it leaves the population and takes all three sites with it.
  const twoCopies = groupClones([pair({ fragment: FRAGMENT, first: "host/src/a.ts", second: "host/src/b.ts" })], REPO);
  const gone = evaluateGroups({ groups: twoCopies, baseline });
  assert.deepEqual(gone.debt, { groups: 0, sites: 0, runnerGroups: 0, runnerSites: 0 });
  assert.equal(debtLine(gone), "debt: 0 groups · 0 sites · of which runners 0 groups / 0 sites");
});

/**
 * THE UNIT, as one table: the same scanner reads every one of these, and the only question that separates a finding from
 * a census count is whether the matched text contains a block of statements (THE UNIT, in the gate's header). Each row is
 * a shape that exists in this tree today - the import preamble `clone_group_grew` was raised about, the runner's terminal
 * members, the C# parameter list, the truncated window jscpd hands over when a match ends mid-body.
 */
const FLOOR_SHAPES = {
  "an import preamble and the two consts beside it": [
    'import path from "node:path";',
    'import process from "node:process";',
    'import { fileURLToPath } from "node:url";',
    'const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");',
    'const gate = "stardew_open_ground_claims/v1";',
  ].join("\n"),
  "brace and paren closers, which are the end of somebody else's body": ["});", "}", ");"].join("\n"),
  "one error-shaping statement":
    'throw new Error(`break_container_source_evidence_${key}:${evidence[key] ?? "missing"}`);',
  "a type literal whose members are separated by semicolons":
    "input: Readonly<{ messageId: string; targetIndex?: number }>,",
  "a literal's members, so `evidence,` and its neighbours": [
    "evidence,",
    "receipt: summarizeReceipt(terminal),",
    "trace,",
  ].join("\n"),
  "a brace inside a message, which is not a block": ['const message = "{ not a block; }";', "const count = 1;"].join(
    "\n",
  ),
};

const STRUCTURAL_SHAPES = {
  "a function body": [
    "function replay(receipt) {",
    "  const terminal = lookup(receipt);",
    "  return terminal;",
    "}",
  ].join("\n"),
  "a body the window cuts off before its closing brace": [
    "function parseEvidence(evidence) {",
    '  const detail = typeof evidence?.detail === "string" ? evidence.detail : "";',
    "  const result = {};",
    '  for (const field of detail.split(";")) {',
    '    const separator = field.indexOf("=");',
  ].join("\n"),
  "a C# constructor body": [
    "public FarmingActionHandler(ExecutionManager executions)",
    "{",
    "    this.executions = executions;",
    "}",
  ].join("\n"),
  "a handler that shapes a terminal in its catch": [
    "  } catch (error) {",
    "    return {",
    '      state: "blocked",',
    "      trace,",
    "    };",
    "  }",
  ].join("\n"),
};

test("the floor is counted and never a finding: every shape the language forces on a file of that kind", () => {
  for (const [name, fragment] of Object.entries(FLOOR_SHAPES))
    assert.notEqual(groupKind(fragment), STRUCTURAL, `${name} is not structural`);
  for (const [name, fragment] of Object.entries(FLOOR_SHAPES))
    assert.equal(hasStatementBlock(fragment), false, `${name}: no block of statements`);
});

test("a body is structural: a function, a constructor, a handler's catch, and a window cut off mid-body", () => {
  for (const [name, fragment] of Object.entries(STRUCTURAL_SHAPES))
    assert.equal(groupKind(fragment), STRUCTURAL, `${name} is a block of statements`);
});

test("a declaration envelope is a façade before it is the floor, because that rule still wins", () => {
  // The precedence is the rule's own history (FACADE, in the gate's header): the catalogue envelope exists to be released,
  // and a parameter list with no body in it is that envelope's text. Neither bucket decides a verdict; the census says
  // which one the split put it in, and this pins which.
  assert.equal(groupKind(["(int X, int Y) actor,", "(int X, int Y) target,", "int slot,"].join("\n")), FACADE);
  assert.equal(
    groupKind(
      [
        "    public LocalExecutionReceipt RequestLocalClaimMuseumReward(",
        "        string requestId,",
        "        int slot)",
      ].join("\n"),
    ),
    FACADE,
  );
});

test("a floor group is counted in the census and passes, and the same three files with a body copied are red", () => {
  // The falsifier for the unit, on jscpd's own report: the SAME three files, differing only in whether the block below the
  // shared preamble is copied. Nothing about the preamble changes, so the only variable is the body.
  const preamble = [
    'import path from "node:path";',
    'import process from "node:process";',
    'import { readFileSync } from "node:fs";',
    'import { fileURLToPath } from "node:url";',
    "",
    'const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");',
    'export const READING_KIND = "syntax_floor_fixture/v1";',
    "",
  ].join("\n");
  const ownBody = (name, number) =>
    [
      `export function ${name}Reading(input) {`,
      `  const scaled = input * ${number};`,
      `  const labelled = "${name}" + String(scaled);`,
      "  return labelled;",
      "}",
      "",
    ].join("\n");
  const sharedBody = [
    "export function sharedReading(input) {",
    "  const scaled = input * 7;",
    '  const labelled = "shared" + String(scaled);',
    "  return labelled;",
    "}",
    "",
  ].join("\n");
  const files = (body) => ({
    "tools/alpha.mjs": preamble + body("alpha", 3),
    "tools/bravo.mjs": preamble + body("bravo", 5),
    "tools/charlie.mjs": preamble + body("charlie", 9),
    // One C# file, because `csharp` is a declared format and a format with no file is a BLOCKED reading rather than none.
    "integrations/stardew/anchor.cs": [
      "internal static class AnchorReading",
      "{",
      "    internal static int Level(string name)",
      "    {",
      "        int parsed = int.TryParse(name, out int value) ? value : 0;",
      "        return Math.Max(0, parsed);",
      "    }",
      "}",
      "",
    ].join("\n"),
  });

  const floor = repoShaped(files(ownBody));
  const floorReading = checkCodeDuplication({
    root: floor.root,
    trees: floor.trees,
    formats: floor.formats,
    baseline: null,
  });
  assert.equal(floorReading.status, "passed", censusLine(floorReading));
  assert.equal(floorReading.syntaxFloor.length, 1);
  assert.equal(floorReading.duplication.length, 0);
  assert.match(
    censusLine(floorReading),
    /· syntax-floor 1 \(3 sites\) · duplication 0 \(0 sites\) · new 0 · grown 0 · baselined 0$/,
  );

  const structural = repoShaped(files(() => sharedBody));
  const structuralReading = checkCodeDuplication({
    root: structural.root,
    trees: structural.trees,
    formats: structural.formats,
    baseline: null,
  });
  assert.equal(structuralReading.status, "failed", censusLine(structuralReading));
  assert.equal(structuralReading.duplication.length, 1, censusLine(structuralReading));
  assert.match(
    structuralReading.findings[0].detail,
    /^clone_group:\d+tokens:3sites: tools\/alpha\.mjs:\d+, tools\/bravo\.mjs:\d+, tools\/charlie\.mjs:\d+ :: /,
  );
});

test("a finding names the commit behind its site, and says unrecorded when no commit holds it", () => {
  // "Predates this lane" is the answer this gate used to accept. It is a commit hash now, and a tree with no commit at
  // all reads `unrecorded` rather than nothing - the two readings a reader has to be able to tell apart.
  const committed = repoShaped(copies(["Alpha", "Bravo", "Charlie"]));
  commitAll(committed.root, "the three copies land");
  const reading = checkCodeDuplication({
    root: committed.root,
    trees: committed.trees,
    formats: committed.formats,
    baseline: null,
  });
  const finding = reading.findings.find((entry) => entry.code === "clone_group");
  assert.ok(finding !== undefined);
  assert.match(finding.attribution.commit, /^[0-9a-f]{7,}$/);
  assert.equal(finding.attribution.subject, "the three copies land");
  assert.match(finding.attribution.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(
    reading.duplication[0].sites.some((site) => site.file === finding.attribution.site.file),
    "the attributed site is one of the group's own sites",
  );
  assert.match(finding.detail, /^clone_group:/, "the attribution lives beside the rule's reading, not inside it");
  assert.match(
    attributionLine(finding.attribution),
    /^[0-9a-f]{7,} \d{4}-\d{2}-\d{2} the three copies land \(host\/src\//,
  );

  const uncommitted = repoShaped(copies(["Alpha", "Bravo", "Charlie"]));
  const noCommit = checkCodeDuplication({
    root: uncommitted.root,
    trees: uncommitted.trees,
    formats: uncommitted.formats,
    baseline: null,
  });
  assert.equal(noCommit.status, "failed");
  assert.match(
    attributionLine(noCommit.findings.find((entry) => entry.code === "clone_group").attribution),
    /^unrecorded \(no commit holds /,
  );
});

test("a baseline that records the floor is named by its own code, and --record-shrinks deletes it", () => {
  // The record was written under the old unit, which counted the import preamble as debt. Under the split it is not a
  // finding and not a pass either: it is a record of something the gate no longer claims is duplication, and the only
  // honest move is to delete it - which is what `--record-shrinks` does, and what `--write-baseline` may not be used for.
  const fragment = FLOOR_SHAPES["an import preamble and the two consts beside it"];
  const floor = groupClones(
    [
      pair({ fragment, first: "host/src/a.ts", second: "host/src/b.ts" }),
      pair({ fragment, first: "host/src/a.ts", second: "host/src/c.ts" }),
    ],
    REPO,
  );
  const recorded = baselinePayload(floor);
  const reading = evaluateGroups({ groups: floor, baseline: recorded });
  assert.deepEqual(
    reading.findings.map((entry) => entry.code),
    ["syntax_floor_clone_baselined"],
  );
  assert.match(reading.findings[0].detail, /^syntax_floor_clone_baselined:[0-9a-f]{12}: the baseline records 3 sites/);
  assert.equal(reading.floorBaselined, 1);
  assert.match(censusLine(reading), / · syntax_floor_baselined 1$/);

  const outcome = recordShrinks({ reading, baseline: recorded });
  assert.deepEqual(outcome.removed, [groupHash(fragment)]);
  assert.deepEqual(outcome.payload.groups, []);
  assert.deepEqual(outcome.after.findings, []);
});

/**
 * THE DECLARATION DOOR. The door exists so a group whose fix belongs to another lane is named with an owner instead of
 * being read as "predates this lane", and every case below is the door refusing something: a fourth copy, a shrunken
 * group, a group that is gone, an entry with no reason, and a baseline write that would bank the entry as debt.
 */
const declarationOf = (hash, sites, overrides = {}) => ({
  hash,
  sites,
  tokens: 50,
  owner: "a lane that owns the partial",
  reason: "the copies share an admission preamble that lane folds",
  ...overrides,
});

test("a declared group passes at its declared size, stays in the duplication census, and is printed with its owner", () => {
  const groups = threeCopies();
  const reading = evaluateGroups({
    groups,
    baseline: { groups: [] },
    declarations: [declarationOf(groups[0].hash, 3)],
  });
  assert.deepEqual(reading.findings, []);
  assert.equal(reading.declared.length, 1);
  assert.equal(reading.duplication.length, 1);
  assert.match(
    censusLine({ ...reading, status: "passed", examined: 1342 }),
    /duplication 1 \(3 sites\) · declared 1 · new 0/,
  );
  assert.match(
    declaredLine(groups[0], declarationOf(groups[0].hash, 3)),
    /^ {2}declared:[0-9a-f]{12}: 3 sites at 50 tokens, at its declared 3 sites · a lane that owns the partial · the copies share an admission preamble that lane folds :: function replay\(receipt\) \{$/,
  );
});

test("a declared group that gained a site is red: a declaration never buys the copy that arrives tomorrow", () => {
  const groups = threeCopies();
  const reading = evaluateGroups({
    groups,
    baseline: { groups: [] },
    declarations: [declarationOf(groups[0].hash, 2)],
  });
  assert.equal(reading.findings.length, 1);
  assert.equal(reading.findings[0].code, "clone_group_grew");
  assert.match(
    reading.findings[0].detail,
    /^clone_group_grew:[0-9a-f]{12}: now 3 sites at 50 tokens, tools\/duplicate-code-declarations\.json declared 2 sites \(a lane that owns the partial\)/,
  );
  assert.match(
    declaredLine(groups[0], declarationOf(groups[0].hash, 2)),
    /^ {2}declared:[0-9a-f]{12}: 3 sites at 50 tokens, GREW from the declared 2 sites, so the copies it did not buy are a finding · /,
    "a row printed for a group this run fails must say it GREW, or the row reads as an accepted declaration",
  );
});

test("a declared group that lost a site, or left the population, is a stale declaration the reader must delete", () => {
  const groups = threeCopies();
  const shrank = evaluateGroups({
    groups,
    baseline: { groups: [] },
    declarations: [declarationOf(groups[0].hash, 4)],
  });
  assert.equal(shrank.findings[0].code, "stale_clone_declaration");
  assert.match(shrank.findings[0].detail, /declares 4 sites and the tree has 3/);
  assert.equal(shrank.staleDeclarations, 1);
  assert.match(declaredLine(groups[0], declarationOf(groups[0].hash, 4)), /SHRANK from the declared 4 sites/u);
  const gone = evaluateGroups({
    groups: [],
    baseline: { groups: [] },
    declarations: [declarationOf("0123456789ab", 3)],
  });
  assert.equal(gone.findings[0].code, "stale_clone_declaration");
  assert.match(gone.findings[0].detail, /no longer has as duplication/);
});

test("--write-baseline records the undeclared population, so a declared group is never banked as debt", () => {
  const groups = threeCopies();
  const reading = evaluateGroups({
    groups,
    baseline: { groups: [] },
    declarations: [declarationOf(groups[0].hash, 3)],
  });
  assert.deepEqual(baselinePayload(reading.undeclared).groups, []);
  assert.equal(baselinePayload(reading.duplication).groups.length, 1);
});

test("--record-shrinks reads the declarations, so the reading it prints after a write is the tree it recorded", () => {
  const groups = threeCopies();
  const declarations = [declarationOf(groups[0].hash, 3)];
  const reading = evaluateGroups({ groups, baseline: { groups: [] }, declarations });
  const outcome = recordShrinks({ reading, baseline: { groups: [] } });
  assert.deepEqual(outcome.removed, []);
  assert.equal(outcome.after.newGroups, 0, "a declared group is not new debt after the write");
  assert.equal(outcome.after.declared.length, 1);
  assert.match(censusLine({ ...outcome.after, status: "passed", examined: 0 }), /declared 1 · new 0 · grown 0/);
});

test("a declaration with no reason, no owner, no site count, or a duplicated hash is an error, not a reading", () => {
  const root = mkdtempSync(join(tmpdir(), "gamebuddy-declarations-"));
  workspaces.push(root);
  mkdirSync(join(root, "tools"), { recursive: true });
  const file = join(root, "tools/duplicate-code-declarations.json");
  const write = (declarations) => writeFileSync(file, JSON.stringify({ declarations }), "utf8");
  const valid = declarationOf("0123456789ab", 3);
  write([valid]);
  assert.deepEqual(readDeclarations({ root }), [valid]);
  write([{ ...valid, reason: "  " }]);
  assert.throws(() => readDeclarations({ root }), /duplicate_code_declarations_malformed:reason:0123456789ab/u);
  write([{ ...valid, owner: "" }]);
  assert.throws(() => readDeclarations({ root }), /duplicate_code_declarations_malformed:owner:0123456789ab/u);
  write([{ ...valid, sites: 2 }]);
  assert.throws(() => readDeclarations({ root }), /duplicate_code_declarations_malformed:sites:0123456789ab/u);
  write([valid, valid]);
  assert.throws(() => readDeclarations({ root }), /duplicate_code_declarations_malformed:duplicate_hash:0123456789ab/u);
  rmSync(file);
  assert.deepEqual(readDeclarations({ root }), [], "no file is nothing declared, not an error");
});

test("a declared group turns the CLI green with its owner printed, and the entry expires when the copies move", () => {
  const { root } = repoShaped(copies(["Alpha", "Bravo", "Charlie"]));
  const residuals = cli(root, "--residuals");
  const hash = residuals.stdout.match(/residual:([0-9a-f]{12}):/u)?.[1];
  assert.ok(hash, residuals.stdout);
  mkdirSync(join(root, "tools"), { recursive: true });
  writeFileSync(
    join(root, "tools/duplicate-code-declarations.json"),
    JSON.stringify({
      declarations: [{ hash, sites: 3, tokens: 50, owner: "another lane", reason: "that lane folds this preamble" }],
    }),
    "utf8",
  );
  git(root, ["add", "-A"]);

  const green = cli(root);
  assert.equal(green.status, 0, green.stdout);
  assert.match(green.stdout, /declared 1 · new 0 · grown 0/u);
  assert.match(
    green.stdout,
    new RegExp(` {2}declared:${hash}: 3 sites at \\d+ tokens, at its declared 3 sites · another lane · `, "u"),
  );
  assert.match(green.stdout, /"declared":1/u);

  writeFileSync(join(root, "host/src/Delta.cs"), copies(["Delta"])["host/src/Delta.cs"], "utf8");
  git(root, ["add", "-A"]);
  const grew = cli(root);
  assert.equal(grew.status, 1, grew.stdout);
  assert.match(grew.stdout, new RegExp(`clone_group_grew:${hash}: now 4 sites`, "u"));
  assert.match(
    grew.stdout,
    new RegExp(` {2}declared:${hash}: 4 sites at \\d+ tokens, GREW from the declared 3 sites`, "u"),
  );
});
