import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { MEMBER_DETAIL_LIMIT, corpusFiles, corpusMembers } from "./run-tool-test-corpus.mjs";

// red-proof: inject  a failing assertion into one member's suite in a copy of the tree -> `members_failed:1`,
//                    `corpus_responsible:<that member>` and one `member … · exit 1 · <U+2716> <test>` line, with
//                    `corpus_derivation:ok`; a script renamed out of the `test:`/`suite:` namespace -> a green
//                    member run (`members_failed:0`) beside `corpus_derivation:defect`, so neither reading can
//                    stand in for the other. Both injections are pinned below on synthetic trees.

const RUNNER = join(dirname(fileURLToPath(import.meta.url)), "run-tool-test-corpus.mjs");
const roots = [];

const PASSING_SUITE = 'import test from "node:test";\ntest("holds", () => {});\n';
const FAILING_SUITE =
  'import test from "node:test";\ntest("the injected suite breaks", () => {\n  throw new Error("injected");\n});\n';

/**
 * One synthetic checkout: the manifest the corpus is derived from, one suite per path, and whatever else the
 * case needs - the quarantine, and the workflow whose `run:` steps name the scripts another entry point runs.
 */
function makeTree({ scripts, suites = {}, quarantine = [], workflow = [] }) {
  const root = mkdtempSync(join(tmpdir(), "tool-test-corpus-"));
  roots.push(root);
  const files = {
    "package.json": JSON.stringify({ scripts }, null, 2),
    "tools/tool-test-corpus-quarantine.json": JSON.stringify(
      { schema: "gamebuddy-tool-test-corpus-quarantine/v1", exclusions: quarantine },
      null,
      2,
    ),
    ".github/workflows/ci.yml": [...workflow, ""].join("\n"),
    ...suites,
  };
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body);
  }
  return root;
}

/** The aggregate's own run against one tree, which is the reading under test: stdout, stderr, exit status. */
function runAggregate(root) {
  const run = spawnSync(process.execPath, [RUNNER, "--root", root], { encoding: "utf8", timeout: 120_000 });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

const lines = (text) => text.split("\n").filter((line) => line !== "");

/** The member names the printer's `  member <name> · <detail>` lines carry, in print order. */
const printedMemberNames = (text) =>
  lines(text)
    .filter((line) => line.startsWith("  member "))
    .map((line) => line.slice("  member ".length, line.indexOf(" · ")));

test.after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

test("a member is one package.json script, however many suites it runs", () => {
  const root = makeTree({
    scripts: {
      "test:one": "node --test tools/one.test.mjs",
      "suite:pair": "node --test tools/two.test.mjs tools/three.test.mjs",
      "check:not-a-test": "node tools/check-something.mjs",
    },
    suites: {
      "tools/one.test.mjs": PASSING_SUITE,
      "tools/two.test.mjs": PASSING_SUITE,
      "tools/three.test.mjs": PASSING_SUITE,
    },
  });
  const { members, notTaken } = corpusMembers({ root });
  assert.deepEqual(
    members.map((member) => member.name),
    ["test:one", "suite:pair"],
  );
  assert.deepEqual(members[1].files, ["tools/two.test.mjs", "tools/three.test.mjs"]);
  assert.deepEqual(corpusFiles({ root }), ["tools/one.test.mjs", "tools/three.test.mjs", "tools/two.test.mjs"]);
  assert.deepEqual(notTaken, []);
});

test("a red member fails the step and is named once, with the derivation still ok", () => {
  const root = makeTree({
    scripts: {
      "test:held": "node --test tools/held.test.mjs",
      "test:broken": "node --test tools/broken.test.mjs",
    },
    suites: { "tools/held.test.mjs": PASSING_SUITE, "tools/broken.test.mjs": FAILING_SUITE },
  });
  const run = runAggregate(root);
  assert.equal(run.status, 1);
  assert.match(
    run.stdout,
    /^corpus_population:2 members \(2 suite files\) elsewhere:0 package:0 untaken:0 quarantined:0 run:2$/m,
  );
  assert.match(run.stdout, /^corpus_derivation:ok$/m);
  assert.match(run.stdout, /^members_failed:1$/m);
  assert.match(run.stdout, /^corpus_responsible:test:broken$/m);
  assert.deepEqual(
    printedMemberNames(run.stdout),
    ["test:broken"],
    "the responsible member is named once, not once per failing test",
  );
  assert.match(run.stdout, /^ {2}member test:broken · exit 1 · \u2716 the injected suite breaks$/m);
  assert.match(run.stdout, /^    clue: ✖ the injected suite breaks/m);
  assert.match(run.stdout, /^    clue: Error: injected$/m);
  assert.doesNotMatch(run.stdout, /corpus_derivation:defect/);
});

test("a script renamed out of test:/suite: is a derivation defect, not a silent exclusion", () => {
  const root = makeTree({
    scripts: {
      "test:held": "node --test tools/held.test.mjs",
      "held-suite": "node --test tools/renamed.test.mjs",
    },
    suites: { "tools/held.test.mjs": PASSING_SUITE, "tools/renamed.test.mjs": PASSING_SUITE },
  });
  const run = runAggregate(root);
  assert.equal(run.status, 1, "a suite the corpus no longer takes must not leave a green step");
  assert.match(run.stdout, /^corpus_population:1 members \(1 suite files\)/m);
  assert.match(run.stdout, /^corpus_derivation:defect:1 script\(s\) the corpus does not take$/m);
  assert.match(
    run.stdout,
    /^ {2}untaken held-suite: runs a gate suite but is neither a `test:`\/`suite:` script nor run by an entry point \(node --test tools\/renamed\.test\.mjs\)$/m,
  );
  assert.match(run.stdout, /^members_failed:0$/m);
});

test("a corpus with no members is a defect, never a pass", () => {
  const root = makeTree({ scripts: { "test:aggregate": "node tools/run-tool-test-corpus.mjs" } });
  const run = runAggregate(root);
  assert.equal(run.status, 1);
  assert.match(run.stdout, /^corpus_population:0 members \(0 suite files\)/m);
  assert.match(run.stdout, /^corpus_derivation:defect:1 script\(s\) the corpus does not take$/m);
  assert.match(run.stdout, /no members: no `test:`\/`suite:` script in package\.json runs/);
  assert.match(
    run.stdout,
    /untaken test:aggregate: it runs a node driver, not `node --test` over tools\/ files; home: none - nothing this tree's CI runs names tools\/run-tool-test-corpus\.mjs \(exemption dated \d{4}-\d{2}-\d{2}, expiring when an entry point or a run script names it\)/,
  );
});

test("a count is read against the population it was taken from", () => {
  const root = makeTree({
    scripts: {
      "test:held": "node --test tools/held.test.mjs",
      "test:already-run": "node --test tools/already-run.test.mjs",
      "test:driver": "node tools/driver.mjs",
    },
    suites: { "tools/held.test.mjs": PASSING_SUITE, "tools/already-run.test.mjs": PASSING_SUITE },
    workflow: ["jobs:", "  quality:", "    steps:", "      - run: pnpm test:already-run"],
  });
  const run = runAggregate(root);
  assert.match(
    run.stdout,
    /^corpus_examined:3 test:\/suite: scripts · 1 members \+ 1 elsewhere \+ 0 package \+ 1 untaken = 3 · dropped 0 of 3 · untaken 1 of 3$/m,
    "every test:/suite: script in package.json is in exactly one bucket, and the line says so",
  );
  assert.match(
    run.stdout,
    /^ {2}untaken test:driver: it runs a node driver, not `node --test` over tools\/ files; home: none - nothing this tree's CI runs names tools\/driver\.mjs \(exemption dated \d{4}-\d{2}-\d{2}, expiring when an entry point or a run script names it\)/m,
  );
});

test("an untaken script names the run that would take it, when one exists", () => {
  const root = makeTree({
    scripts: {
      "test:held": "node --test tools/held.test.mjs",
      "test:driver": "node tools/driver.mjs",
    },
    suites: { "tools/held.test.mjs": PASSING_SUITE },
    workflow: ["jobs:", "  quality:", "    steps:", "      - run: node tools/driver.mjs"],
  });
  const run = runAggregate(root);
  assert.match(
    run.stdout,
    /^ {2}untaken test:driver: it runs a node driver, not `node --test` over tools\/ files; home: \.github\/workflows\/ci\.yml runs tools\/driver\.mjs/m,
    "a script CI already runs is a home, and no exemption is claimed for it",
  );
  assert.doesNotMatch(run.stdout, /exemption dated/);
});

test("a named exclusion is reported, and it does not fail the step", () => {
  const root = makeTree({
    scripts: {
      "test:held": "node --test tools/held.test.mjs",
      "test:page": "cd dialogue-web && pnpm exec playwright test tests/page.spec.ts --project=chromium",
    },
    suites: { "tools/held.test.mjs": PASSING_SUITE },
  });
  const run = runAggregate(root);
  assert.equal(run.status, 0, "a script that is not a corpus member is a reading, not a defect of the rule");
  assert.match(run.stdout, /^corpus_derivation:ok$/m);
  assert.match(
    run.stdout,
    /^corpus_untaken:1 of 2 test:\/suite: scripts nothing in this tree's CI runs; each is named below/m,
  );
  assert.match(
    run.stdout,
    /^ {2}untaken test:page: it runs playwright, not `node --test` over tools\/ files; home: none - nothing this tree's CI runs names tests\/page\.spec\.ts \(exemption dated \d{4}-\d{2}-\d{2}, expiring when an entry point or a run script names it\) \(cd dialogue-web && pnpm exec playwright test tests\/page\.spec\.ts --project=chromium\)$/m,
  );
});

test("a suite another entry point runs is not a member", () => {
  const root = makeTree({
    scripts: {
      "test:held": "node --test tools/held.test.mjs",
      "test:already-run": "node --test tools/already-run.test.mjs",
    },
    suites: { "tools/held.test.mjs": PASSING_SUITE, "tools/already-run.test.mjs": PASSING_SUITE },
    workflow: ["jobs:", "  quality:", "    steps:", "      - run: pnpm test:already-run"],
  });
  const { members, notTaken } = corpusMembers({ root });
  assert.deepEqual(
    members.map((member) => member.name),
    ["test:held"],
  );
  assert.deepEqual(notTaken, []);
});

test("five member details are printed and the rest are counted", () => {
  const scripts = {};
  const suites = {};
  for (let index = 0; index < 7; index += 1) {
    scripts[`test:broken-${index}`] = `node --test tools/broken-${index}.test.mjs`;
    suites[`tools/broken-${index}.test.mjs`] = FAILING_SUITE;
  }
  const run = runAggregate(makeTree({ scripts, suites }));
  assert.equal(run.status, 1);
  assert.match(run.stdout, /^members_failed:7$/m);
  assert.match(run.stdout, /^corpus_responsible:(test:broken-\d,){6}test:broken-\d$/m);
  assert.equal(MEMBER_DETAIL_LIMIT, 5, "the cap is published as five details, and the rest are counted");
  assert.deepEqual(
    printedMemberNames(run.stdout),
    ["test:broken-0", "test:broken-1", "test:broken-2", "test:broken-3", "test:broken-4"],
    "five of the seven failing members are printed by name",
  );
  assert.match(run.stdout, /^ {2}… and 2 more members failed, run them individually$/m);
});

test("a quarantined suite that is still red holds, and one that passes now fails the step", () => {
  const stillRed = makeTree({
    scripts: {
      "test:held": "node --test tools/held.test.mjs",
      "test:quarantined": "node --test tools/quarantined.test.mjs",
    },
    suites: { "tools/held.test.mjs": PASSING_SUITE, "tools/quarantined.test.mjs": FAILING_SUITE },
    quarantine: [{ file: "tools/quarantined.test.mjs", owner: "a lane", reason: "injected for this case" }],
  });
  const held = runAggregate(stillRed);
  assert.equal(held.status, 0);
  assert.match(held.stdout, /quarantined:1 run:1$/m);
  assert.match(held.stdout, /^members_failed:0$/m);

  const goneGreen = makeTree({
    scripts: {
      "test:held": "node --test tools/held.test.mjs",
      "test:quarantined": "node --test tools/quarantined.test.mjs",
    },
    suites: { "tools/held.test.mjs": PASSING_SUITE, "tools/quarantined.test.mjs": PASSING_SUITE },
    quarantine: [{ file: "tools/quarantined.test.mjs", owner: "a lane", reason: "injected for this case" }],
  });
  const green = runAggregate(goneGreen);
  assert.equal(green.status, 1, "an exclusion outliving its defect must fail the step");
  assert.match(green.stderr, /tool_test_corpus_quarantine_stale:tools\/quarantined\.test\.mjs/);
  assert.match(green.stdout, /^members_failed:0$/m);
});

test("a quarantined file leaves its member's run, it does not remove the member", () => {
  const root = makeTree({
    scripts: { "suite:pair": "node --test tools/held.test.mjs tools/quarantined.test.mjs" },
    suites: { "tools/held.test.mjs": PASSING_SUITE, "tools/quarantined.test.mjs": FAILING_SUITE },
    quarantine: [{ file: "tools/quarantined.test.mjs", owner: "a lane", reason: "injected for this case" }],
  });
  const run = runAggregate(root);
  assert.equal(run.status, 0);
  assert.match(
    run.stdout,
    /^corpus_population:1 members \(2 suite files\) elsewhere:0 package:0 untaken:0 quarantined:1 run:1$/m,
  );
  assert.match(run.stdout, /^members_failed:0$/m);
});

test("a quarantine entry naming no corpus file fails the step", () => {
  const root = makeTree({
    scripts: { "test:held": "node --test tools/held.test.mjs" },
    suites: { "tools/held.test.mjs": PASSING_SUITE },
    quarantine: [{ file: "tools/gone.test.mjs", owner: "a lane", reason: "injected for this case" }],
  });
  const run = runAggregate(root);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /tool_test_corpus_quarantine_unknown_file:tools\/gone\.test\.mjs/);
});

test("the roots are the registry's, and a gate falsifier outside them is named rather than dropped", () => {
  const root = makeTree({
    scripts: {
      "test:moved": "node --test gates/meta/check-moved.test.mjs",
      "test:unrooted": "node --test gatez/check-unrooted.test.mjs",
      "test:owned-elsewhere": "node --test integrations/stardew/tests/stardew-thing.test.mjs",
    },
    suites: {
      "gates/meta/check-moved.test.mjs": PASSING_SUITE,
      "gatez/check-unrooted.test.mjs": PASSING_SUITE,
      "integrations/stardew/tests/stardew-thing.test.mjs": PASSING_SUITE,
    },
  });
  const { members, unrooted, notTaken } = corpusMembers({ root });
  assert.deepEqual(
    members.map((member) => member.name),
    ["test:moved"],
    "a suite in a domain directory is taken, because the roots come from the gate registry and not from this rule",
  );
  assert.deepEqual(
    unrooted.map((entry) => entry.name),
    ["test:unrooted"],
    "a gate falsifier no root covers is a defect of the rule, so it is named instead of leaving the corpus in silence",
  );
  assert.deepEqual(notTaken, [], "a suite another job owns is neither taken nor reported as a corpus defect");

  const run = runAggregate(root);
  assert.equal(run.status, 1, "a suite the corpus cannot reach must not leave a green step");
  assert.match(run.stdout, /^corpus_derivation:defect:1 script\(s\) the corpus does not take$/m);
  assert.match(
    run.stdout,
    /^ {2}unrooted test:unrooted: names a gate falsifier that no `GATE_DIRECTORIES` entry covers, so no command takes it \(gatez\/check-unrooted\.test\.mjs\)$/m,
  );
});
