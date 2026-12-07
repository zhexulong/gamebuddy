#!/usr/bin/env node
/**
 * The falsifiers for `gates/meta/audit-gate-red-proofs.mjs` - the gate that asks whether every other gate has
 * been seen red. Each test here injects the defect the audit exists to name and requires the audit to
 * name it, because a coverage gate that cannot go red is the illusion it was written to remove.
 *
 * The tree is synthetic on purpose: the question is whether the READING reacts to a marker appearing and
 * disappearing, so the fixture must be the only thing that changes.
 *
 * The marker keyword is assembled from two strings rather than written out: this file is owned by the
 * audit under test, and a literal marker here would be read as one of the audit's own proofs.
 *
 * red-proof: inject  the anchor test removed from `readRedProofMarkers`, so a marker inside a string literal counts ->
 *                    `✖ a marker on a code line is not a marker, so a gate cannot satisfy itself` (with five more),
 *                    exit 1; the unmodified audit passes all ten cases, exit 0 (gates/meta/audit-gate-red-proofs.test.mjs)
 *
 * red-proof: inject  this suite's gate-file scan re-spelled as `/^check-.*\.mjs$/` in a copy whose population is widened
 *                    to `audit-*` and whose index drop is silenced -> the re-spelled scan passed while asking `isGateFile`
 *                    named the planted untracked gate file it never looked at (gates/meta/audit-gate-red-proofs.test.mjs)
 *
 * red-proof: inject  the untracked term made a suffix that disappears at zero, as this audit had it before -> "a zero
 *                    complement is a reading that has to be printed, not an absence a reader fills in", actual
 *                    `... unreadable=0 ` with no term at all (gates/meta/audit-gate-red-proofs.test.mjs)
 *
 * red-proof: inject  a gate's falsifier moved out of the directory its claim cites -> the claim resolves by the name it
 *                    carries and the gate stays proven; a second copy of that name makes it `pointer_ambiguous`
 *                    naming both files, and removing both makes it `pointer_missing`
 *                    (gates/meta/audit-gate-red-proofs.test.mjs)
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  auditGateRedProofs,
  describeExecutionLine,
  describeGateCensus,
  describeMutationLine,
  describePopulationLine,
  evaluate,
  readRedProofMarkers,
  runRedProofEvidence,
} from "./audit-gate-red-proofs.mjs";
import { POPULATION_FIELDS } from "../../tools/lib/assert-non-vacuous.mjs";
import { isGateFile } from "../../tools/lib/gate-population.mjs";
import { describeRedProofDebtCensus, judgeRedProofDebt } from "../../tools/lib/red-proof-debt.mjs";

const REPOSITORY_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const KEYWORD = ["red", "proof"].join("-");
const marker = (kind, claim, pointer) => `\n * ${KEYWORD}: ${kind}  ${claim} (${pointer})\n`;

/** The fixture tree is a git repository with its files staged: the population is the index, not the directory. */
const git = (root, ...args) => execFileSync("git", args, { cwd: root, stdio: "ignore" });

function makeTree(files, packageExtra = {}) {
  const root = mkdtempSync(join(tmpdir(), "gamebuddy-red-proofs-"));
  const write = (path, contents) => {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), contents, "utf8");
  };
  write(
    "package.json",
    JSON.stringify({
      scripts: {
        "check:a": "node tools/check-a.mjs",
        "check:aggregate": "pnpm check:a",
        falsifiers: "node --test tools/check-a.test.mjs",
        build: "node tools/check-a.mjs",
      },
      ...packageExtra,
    }),
  );
  // An executable falsifier: it reaches the gate and asserts the failure its marker names. A fixture whose suite only
  // says "the falsifier suite" is a PROSE proof under the rule this suite exists to enforce, and every test that
  // expects `proven` has to supply the code rather than a sentence.
  write(
    "tools/check-a.test.mjs",
    'import assert from "node:assert/strict";\nimport { checkA } from "./check-a.mjs";\n' +
      'export const probe = () => assert.equal(checkA("omitted"), "fixture_lane_missing_required_action");\n',
  );
  for (const [path, contents] of Object.entries(files)) write(path, contents);
  git(root, "init", "-q");
  git(root, "add", "-A");
  return root;
}

const gateSource = (comment) => `#!/usr/bin/env node\n${comment}\nprocess.exit(0);\n`;
const statusOf = (reading, gate) => reading.records.find((record) => record.id === gate)?.status;
const codesFor = (findings, gate) => findings.filter((finding) => finding.gate === gate).map((finding) => finding.code);
const evaluateAgainst = (root, gates) => evaluate({ reading: auditGateRedProofs({ root }), baseline: { gates } });
// The census-level finding is about the population this reading examined, not about any gate in the fixture, so the
// fixtures below assert on what their gates earned and this helper keeps that one out of the comparison.
const gateFindings = (findings) => findings.filter((finding) => finding.code !== "red_proof_debt_population_empty");

test("a declared red proof is proven; deleting it names the gate, its aggregate, and the stale baseline entry", () => {
  const proof = marker(
    "inject",
    "a lane set that omits an action its run needs -> fixture_lane_missing_required_action",
    "tools/check-a.test.mjs",
  );
  const root = makeTree({ "tools/check-a.mjs": gateSource(proof) });
  try {
    // Recorded as a gap yesterday, closed today - so the entry is stale and the ratchet must say so.
    const proven = evaluateAgainst(root, ["check:a", "check:aggregate"]);
    const reading = auditGateRedProofs({ root });
    assert.equal(statusOf(reading, "check:a"), "proven");
    assert.equal(statusOf(reading, "check:aggregate"), "proven");
    assert.deepEqual(codesFor(proven.findings, "check:a"), ["baseline_entry_stale"]);
    assert.equal(reading.proven.find((record) => record.id === "check:a").proofs[0].kind, "inject");

    // The injection: the marker disappears, nothing else changes. The aggregate cannot stay green behind it.
    writeFileSync(join(root, "tools/check-a.mjs"), gateSource("// no proof here"), "utf8");
    const cleared = evaluateAgainst(root, []);
    const unproven = auditGateRedProofs({ root });
    assert.equal(statusOf(unproven, "check:a"), "unproven");
    assert.equal(statusOf(unproven, "check:aggregate"), "unproven_via_members");
    assert.deepEqual(codesFor(cleared.findings, "check:a"), ["no_red_proof"]);
    assert.deepEqual(codesFor(cleared.findings, "check:aggregate"), ["no_red_proof"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a recorded gap holds the ratchet, and recording it as proven again fails it", () => {
  const root = makeTree({ "tools/check-a.mjs": gateSource("// no proof here") });
  try {
    const held = evaluateAgainst(root, ["check:a", "check:aggregate"]);
    assert.deepEqual(gateFindings(held.findings), []);
    assert.equal(held.held, 2);
    // The baseline only tightens: an entry that is proven now cannot keep excusing the gate.
    writeFileSync(
      join(root, "tools/check-a.mjs"),
      gateSource(marker("inject", "an omission -> fixture_lane_missing_required_action", "tools/check-a.test.mjs")),
      "utf8",
    );
    const stale = evaluateAgainst(root, ["check:a", "check:aggregate"]);
    assert.deepEqual(codesFor(stale.findings, "check:a"), ["baseline_entry_stale"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a baseline entry whose gate no longer exists is stale, so the file cannot outlive its gates", () => {
  const root = makeTree({ "tools/check-a.mjs": gateSource("// no proof here") });
  try {
    const findings = evaluateAgainst(root, ["check:a", "check:deleted-long-ago"]).findings;
    assert.deepEqual(codesFor(findings, "check:deleted-long-ago"), ["baseline_entry_stale"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a marker on a code line is not a marker, so a gate cannot satisfy itself", () => {
  const root = makeTree({
    "tools/check-a.mjs": gateSource(`const pattern = "${KEYWORD}: inject  something long enough to look real";`),
  });
  try {
    const reading = auditGateRedProofs({ root });
    assert.equal(readRedProofMarkers({ root, file: "tools/check-a.mjs" }).length, 0);
    assert.equal(statusOf(reading, "check:a"), "unproven");
    assert.deepEqual(codesFor(evaluateAgainst(root, []).findings, "check:a"), ["no_red_proof"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a proof that names a file which is not on disk is a dead claim the baseline cannot hold", () => {
  const root = makeTree({
    "tools/check-a.mjs": gateSource(
      marker("inject", "an omission -> fixture_lane_missing_required_action", "tools/check-a-vanished.test.mjs"),
    ),
  });
  try {
    const reading = auditGateRedProofs({ root });
    assert.equal(statusOf(reading, "check:a"), "pointer_missing");
    // Recorded as a gap AND unreadable: the recording does not excuse a claim nobody can check.
    const findings = evaluateAgainst(root, ["check:a"]).findings;
    assert.deepEqual(codesFor(findings, "check:a"), ["red_proof_pointer_missing"]);
    assert.match(findings[0].detail, /tools\/check-a-vanished\.test\.mjs/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a marker whose kind is not one the ledger reads is reported, not skipped and not recorded", () => {
  const root = makeTree({
    "tools/check-a.mjs": gateSource(`\n * ${KEYWORD}: vibes  it felt red when I ran it by hand\n`),
  });
  try {
    const reading = auditGateRedProofs({ root });
    assert.equal(statusOf(reading, "check:a"), "malformed");
    assert.deepEqual(codesFor(evaluateAgainst(root, ["check:a"]).findings, "check:a"), ["red_proof_kind_unknown"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The defect this reading was widened for: `676127db` moved the gate scripts from `tools/` into `gates/`, and 126 claims
// kept naming the old path, so the census counted them as pointing at nothing while every file sat two directories away.
// A path is a position; the name a claim cites is content. The second half is the boundary: two files carrying that name
// is a guess, and a reading that can only guess has to say so instead of picking the nearer one.
test("a pointer resolves by the name it cites, and a name two files carry is reported as the guess it is", () => {
  const suite =
    'export const probe = () => assert.equal(checkMoved("omitted"), "fixture_lane_missing_required_action");\n';
  const root = makeTree(
    {
      "gates/data/check-moved.mjs": gateSource(
        marker("inject", "an omission -> fixture_lane_missing_required_action", "tools/check-moved.test.mjs"),
      ),
      "gates/data/check-moved.test.mjs": suite,
    },
    { scripts: { "check:moved": "node gates/data/check-moved.mjs" } },
  );
  try {
    // The suite moved out of `tools/`; the claim names the path it had. The one file carrying that name is it.
    const record = () => auditGateRedProofs({ root }).records.find((entry) => entry.id === "check:moved");
    assert.equal(statusOf(auditGateRedProofs({ root }), "check:moved"), "proven");
    assert.deepEqual(
      record().resolutions.map((resolution) => [resolution.pointer, resolution.status, resolution.file]),
      [["tools/check-moved.test.mjs", "moved", "gates/data/check-moved.test.mjs"]],
      "the claim names a path that is gone and a name that is not",
    );

    // A second copy of the same name: which file the claim means can no longer be read, so it is not a proof.
    mkdirSync(join(root, "gates/arch"), { recursive: true });
    writeFileSync(join(root, "gates/arch/check-moved.test.mjs"), suite, "utf8");
    assert.equal(statusOf(auditGateRedProofs({ root }), "check:moved"), "pointer_ambiguous");
    const guess = evaluateAgainst(root, []).findings.find((finding) => finding.gate === "check:moved");
    assert.equal(guess.code, "red_proof_pointer_ambiguous");
    assert.match(guess.detail, /gates\/arch\/check-moved\.test\.mjs/u, {
      message: "the ambiguity has to name one candidate, or the operator has to guess back",
    });
    assert.match(guess.detail, /gates\/data\/check-moved\.test\.mjs/u, { message: "and the other" });

    // Both gone: a name nothing carries is the claim pointing at nothing - still red, and it says where it looked.
    rmSync(join(root, "gates/data/check-moved.test.mjs"));
    rmSync(join(root, "gates/arch/check-moved.test.mjs"));
    assert.equal(statusOf(auditGateRedProofs({ root }), "check:moved"), "pointer_missing");
    const gone = evaluateAgainst(root, []).findings.find((finding) => finding.gate === "check:moved");
    assert.equal(gone.code, "red_proof_pointer_missing");
    assert.match(gone.detail, /check-moved\.test\.mjs/u, { message: "the basename is what could not be found" });
    assert.match(gone.detail, /gates, tools/u, { message: "the directories searched are named" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a proof's pointer is executed when a runner names the file or the project directory it sits in", () => {
  const files = {
    "integrations/stardew/tests/Project/InjectedTests.cs": "// the injected fact\n",
    "integrations/stardew/tests/Elsewhere/Unrun.cs": "// a project no command runs\n",
  };
  // The declaration lives in `gateRedProofs`, which is where a gate whose command runs a project keeps its proof:
  // `dotnet test <project>` names no file of its own.
  const tree = (pointer) =>
    makeTree(files, {
      scripts: { "check:a": "dotnet test integrations/stardew/tests/Project" },
      gateRedProofs: {
        "check:a": `inject a failing fact compiled beside the real sources -> \`Failed: 1, Passed: 1\` and exit 1 (${pointer})`,
      },
    });

  // `dotnet test <project directory>` compiles every file beneath it, so the fact's own file is run.
  const executed = tree("integrations/stardew/tests/Project/InjectedTests.cs");
  try {
    const reading = auditGateRedProofs({ root: executed });
    assert.equal(statusOf(reading, "check:a"), "proven");
    assert.deepEqual(reading.unexecutedProofs, []);
  } finally {
    rmSync(executed, { recursive: true, force: true });
  }

  // The injection: the same marker naming a project nothing runs. Proven still, but the census must say the
  // proof points at a file no command reaches - which is the reading this derivation exists for.
  const orphaned = tree("integrations/stardew/tests/Elsewhere/Unrun.cs");
  try {
    const reading = auditGateRedProofs({ root: orphaned });
    assert.equal(statusOf(reading, "check:a"), "proven");
    assert.deepEqual(
      reading.unexecutedProofs.map((entry) => entry.pointer),
      ["integrations/stardew/tests/Elsewhere/Unrun.cs"],
    );
  } finally {
    rmSync(orphaned, { recursive: true, force: true });
  }
});

test("the population is the declared gate scripts plus the gate files no script names", () => {
  const root = makeTree({
    "tools/check-a.mjs": gateSource(
      marker("inject", "a lane set that omits a required action", "tools/check-a.test.mjs"),
    ),
    "tools/check-orphan.mjs": gateSource("// reachable by no script\n"),
  });
  try {
    const reading = auditGateRedProofs({ root });
    const ids = reading.records.map((record) => record.id);
    // Derived from package.json's `audit:`/`check:`/`test:` namespace: `build` is not a gate.
    assert.deepEqual(
      ids.filter((id) => id.includes(":")),
      ["check:a", "check:aggregate"],
    );
    // The directory half is the gates a script never names, and it is mandatory: a gate nobody types
    // is exactly the one that stops working without a symptom.
    assert.ok(ids.includes("tools/check-orphan.mjs"), `orphan gate missing from ${ids.join(", ")}`);
    assert.equal(reading.population.unclaimedByScript, 1);
    assert.equal(statusOf(reading, "tools/check-orphan.mjs"), "unproven");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The population is the index, so a gate file no commit carries is nobody's yet: it must not fail the census, and it
// must not disappear either. Staging the same file makes it a gate like any other, and its unreadable marker then fails
// the run - the leniency is about which gate is judged, never about how a marker is parsed.
test("a gate file the index does not carry is inert and published; staged, it is judged", () => {
  const root = makeTree({ "tools/check-a.mjs": gateSource("// no proof here") });
  try {
    writeFileSync(
      join(root, "tools/check-planted.mjs"),
      gateSource(`\n * ${KEYWORD}: vibes  it felt red when I ran it by hand\n`),
      "utf8",
    );
    const untracked = auditGateRedProofs({ root });
    assert.deepEqual(untracked.population.untrackedNotCounted, ["tools/check-planted.mjs"]);
    assert.equal(untracked.population.total, 2, "the untracked gate is not in the population");
    assert.equal(statusOf(untracked, "tools/check-planted.mjs"), undefined);
    assert.deepEqual(gateFindings(evaluateAgainst(root, ["check:a", "check:aggregate"]).findings), []);

    git(root, "add", "tools/check-planted.mjs");
    const staged = auditGateRedProofs({ root });
    assert.deepEqual(staged.population.untrackedNotCounted, [], "a staged gate file is in the index");
    assert.equal(staged.population.total, 3);
    assert.equal(statusOf(staged, "tools/check-planted.mjs"), "malformed");
    assert.deepEqual(
      codesFor(evaluateAgainst(root, ["check:a", "check:aggregate"]).findings, "tools/check-planted.mjs"),
      ["red_proof_kind_unknown"],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the census counts the gates that cannot see a zero population, and the ones that print no report at all", () => {
  const report = (fields) =>
    `#!/usr/bin/env node\nprocess.stdout.write('{"gate":"stub/v1","status":"passed","checks":[],${fields}}\\n');\n`;
  const root = makeTree({
    "tools/check-a.mjs": gateSource("// no proof here"),
    // A report that names no field the shared judge reads: a zero in it is invisible.
    "tools/check-invisible.mjs": report("'\"count\":0'"),
    // A report that does name one: the judge can see it, so it is not part of the count.
    "tools/check-visible.mjs": report("'\"population\":3'"),
    // A gate that prints no report is not judged on a population at all, and is not counted as reporting.
    "tools/check-silent.mjs": gateSource("// a human sentence on stdout, no report"),
  });
  try {
    const census = auditGateRedProofs({ root }).zeroPopulationPass;
    assert.deepEqual(census.reporting.sort(), ["tools/check-invisible.mjs", "tools/check-visible.mjs"]);
    assert.deepEqual(census.invisible, ["tools/check-invisible.mjs"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// One list, two readers: the static census looks for the SAME field names `assertNonVacuous` reads at runtime. Two
// spellings of that list disagree the first time a member is added to one of them, and the disagreement is silent - the
// census would report a gate as blind while the judge reads its population perfectly well.
test("the static census reads exactly the field names the shared judge reads", () => {
  for (const field of POPULATION_FIELDS) {
    const root = makeTree({
      "tools/check-a.mjs": gateSource("// no proof here"),
      ["tools/check-field.mjs"]: `#!/usr/bin/env node\nprocess.stdout.write('{"gate":"stub/v1","status":"passed","checks":[],"${field}":2}\\n');\n`,
    });
    try {
      assert.deepEqual(
        auditGateRedProofs({ root }).zeroPopulationPass.invisible,
        [],
        `a report carrying \`${field}\` must be readable by the census`,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("an external label leaves the debt set, and a command nothing invokes fails the run", () => {
  // A project runner: `pnpm knip` names no file here, so the declaration lives beside the command that defines it.
  const declared = (command, howItFails) => ({ "check:knip": `external ${command} — ${howItFails}` });
  const invoked = makeTree(
    {},
    { scripts: { "check:knip": "pnpm knip" }, gateRedProofs: declared("pnpm knip", "an unused export exits 1") },
  );
  try {
    const reading = auditGateRedProofs({ root: invoked });
    assert.equal(statusOf(reading, "check:knip"), "external");
    assert.deepEqual(
      reading.external.map((record) => record.external[0].command),
      ["pnpm knip"],
      "the record keeps the command a reader would run",
    );
    assert.deepEqual(
      reading.gaps.map((gap) => gap.gate),
      [],
      "an external gate owes no in-repo proof",
    );
    // The ratchet tightens here too: the entry recorded while it was unproven is now stale.
    assert.deepEqual(codesFor(evaluateAgainst(invoked, ["check:knip"]).findings, "check:knip"), [
      "baseline_entry_stale",
    ]);
  } finally {
    rmSync(invoked, { recursive: true, force: true });
  }

  // The same label with a command no script and no workflow runs: a silencer, named as one.
  const uninvoked = makeTree(
    {},
    { scripts: { "check:knip": "pnpm knip" }, gateRedProofs: declared("pnpm knip:invented", "a typo exits 1") },
  );
  try {
    const reading = auditGateRedProofs({ root: uninvoked });
    assert.equal(statusOf(reading, "check:knip"), "external", "the label is read; the runner is what fails");
    assert.deepEqual(reading.externalWithoutRunner, [{ gate: "check:knip", command: "pnpm knip:invented" }]);
    assert.deepEqual(codesFor(evaluateAgainst(uninvoked, []).findings, "check:knip"), ["external_runner_not_invoked"]);
  } finally {
    rmSync(uninvoked, { recursive: true, force: true });
  }
});

test("an external label with no failure clause is unreadable, not a pass", () => {
  const root = makeTree(
    {},
    { scripts: { "check:knip": "pnpm knip" }, gateRedProofs: { "check:knip": "external pnpm knip --all" } },
  );
  try {
    const reading = auditGateRedProofs({ root });
    assert.equal(statusOf(reading, "check:knip"), "malformed");
    assert.deepEqual(codesFor(evaluateAgainst(root, []).findings, "check:knip"), ["red_proof_kind_unknown"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an aggregate whose members are proven or external is external, and one with an unproven member is not", () => {
  const external = { "check:knip": "external pnpm knip — an unused export exits 1" };
  const root = makeTree(
    {
      "tools/check-a.mjs": gateSource(
        marker("inject", "a lane set that omits a required action", "tools/check-a.test.mjs"),
      ),
    },
    {
      scripts: {
        "check:a": "node tools/check-a.mjs",
        "check:aggregate": "pnpm check:a && pnpm check:knip",
        "check:knip": "pnpm knip",
      },
      gateRedProofs: external,
    },
  );
  try {
    const reading = auditGateRedProofs({ root });
    assert.equal(statusOf(reading, "check:a"), "proven");
    assert.equal(statusOf(reading, "check:knip"), "external");
    assert.equal(statusOf(reading, "check:aggregate"), "external");
    // The arithmetic the census prints: every gate is proven, external, or still owes a proof.
    assert.equal(
      reading.proven.length + reading.external.length + reading.gaps.length,
      reading.population.total,
      "proven + external + owing must be the population",
    );

    // An unproven member takes the aggregate back out of the external set.
    writeFileSync(join(root, "tools/check-a.mjs"), gateSource("// no proof here"), "utf8");
    assert.equal(statusOf(auditGateRedProofs({ root }), "check:aggregate"), "unproven_via_members");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// A `test:` script that names a POPULATION instead of files is a runner, and the derivation reads literal paths: a glob
// (`bun test "tools/lib/*.test.mjs"`, 84 suites) and a delegation (`pnpm --filter <package> test`, whose package script
// spells the glob) both read `unassessed` - "runs no file in this repository" - while running every member of one. The
// three tests below are the rule and its two boundaries.
test("a script whose command names a population is judged by the GATE FALSIFIERS it runs, and one with no proof is named", () => {
  // The member is a gate's own falsifier: `gates/check-one.mjs` is the gate, this is the suite beside it. A library unit
  // test (`tools/lib/one.test.mjs` beside `tools/lib/one.mjs`) is NOT owed a proof - measured: requiring one of every
  // member made `test:tools-lib`'s 84 library suites read as 84 findings.
  const memberFile = "gates/check-one.test.mjs";
  const root = makeTree(
    {
      [memberFile]: 'import assert from "node:assert/strict";\nassert.equal(1, 1);\n',
      "gates/check-one.mjs": "// a gate script, so the suite beside it is a gate falsifier\n",
    },
    { scripts: { "test:libs": 'bun test "gates/*.test.mjs"' } },
  );
  try {
    const reading = auditGateRedProofs({ root });
    assert.notEqual(statusOf(reading, "test:libs"), "unassessed", "a glob runs the files it expands to");
    assert.equal(statusOf(reading, "test:libs"), "unproven_via_members");
    assert.deepEqual(reading.records.find((record) => record.id === "test:libs").memberFiles, [
      { file: memberFile, owed: true, proven: false },
    ]);
    const findings = evaluateAgainst(root, []).findings;
    assert.deepEqual(codesFor(findings, "test:libs"), ["no_red_proof"]);
    assert.match(findings.find((finding) => finding.gate === "test:libs").detail, /gates\/check-one\.test\.mjs/u);
    // The census still partitions with the new verdict: the runner is a gap, and it is not counted twice.
    assert.equal(
      reading.proven.length + reading.external.length + reading.gaps.length,
      reading.population.total,
      "proven + external + owing must be the population",
    );

    // The same member WITH a proof: every member proves, so the runner inherits and nothing is named.
    writeFileSync(
      join(root, memberFile),
      `${marker("inject", "an omitted action -> fixture_lane_missing_required_action", memberFile)}export const probe = 0;\n`,
      "utf8",
    );
    const proven = auditGateRedProofs({ root });
    assert.deepEqual(
      proven.records.find((record) => record.id === "test:libs").memberFiles,
      [{ file: memberFile, owed: true, proven: true }],
      "the member states the proof itself",
    );
    assert.equal(statusOf(proven, "test:libs"), "proven");
    assert.deepEqual(codesFor(evaluateAgainst(root, []).findings, "test:libs"), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a population that expands to no file stays unassessed, never a silent pass", () => {
  const root = makeTree(
    { "tools/lib/one.test.mjs": "export const probe = 0;\n" },
    { scripts: { "test:libs": 'bun test "tools/lib/absent/*.test.mjs"' } },
  );
  try {
    const reading = auditGateRedProofs({ root });
    assert.deepEqual(reading.records.find((record) => record.id === "test:libs").memberFiles, []);
    assert.equal(statusOf(reading, "test:libs"), "unassessed");
    assert.deepEqual(codesFor(evaluateAgainst(root, []).findings, "test:libs"), ["gate_unassessed"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a script that delegates to a workspace package is read through that package's own script", () => {
  // The delegated member is a GATE FALSIFIER (`gates/one.test.mjs` beside `gates/one.mjs`), so the package's glob yields a
  // member that owes a proof. A library unit test in the same glob owes nothing and is not named.
  const memberFile = "packages/program/gates/one.test.mjs";
  const root = makeTree(
    {
      "packages/program/package.json": JSON.stringify({
        name: "@gamebuddy/program",
        scripts: { test: "node --test \"gates/*.test.mjs\"" },
      }),
      [memberFile]: "export const probe = 0;\n",
      "packages/program/gates/one.mjs": "// a gate script, so the suite beside it is a gate falsifier\n",
    },
    { scripts: { "test:program": "pnpm --filter @gamebuddy/program test" }, workspaces: ["packages/*"] },
  );
  try {
    const reading = auditGateRedProofs({ root });
    assert.deepEqual(
      reading.records.find((record) => record.id === "test:program").memberFiles.map((entry) => entry.file),
      [memberFile],
      "the delegation's paths are spelled in the package's manifest and resolve against that directory",
    );
    assert.equal(statusOf(reading, "test:program"), "unproven_via_members");
    assert.deepEqual(codesFor(evaluateAgainst(root, []).findings, "test:program"), ["no_red_proof"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// `bun test tools/lib` is the form that runs through pnpm on Windows - the quoted glob reaches bun unexpanded, which is why
// the runner names the folder. A directory is a population only in that ONE-path runner shape, and only in the SCRIPT half:
// a workflow line, or a command with two paths, mentions a directory as an argument and runs no suite because of it.
test("a runner over one directory is judged by the GATE FALSIFIERS beneath it, and a mention of one is not a run", () => {
  // The folder holds a gate's own falsifier (`gates/one.test.mjs` beside `gates/one.mjs`) and a plain module beside it. Only
  // the falsifier is owed a proof: a library unit test is not a gate.
  const suite = "gates/one.test.mjs";
  const root = makeTree(
    {
      [suite]: "export const probe = 0;\n",
      "gates/one.mjs": "// a gate script, so the suite beside it is a gate falsifier\n",
      "gates/helper.mjs": "export const helper = 0;\n",
    },
    { scripts: { "test:libs": "bun test gates" } },
  );
  try {
    const reading = auditGateRedProofs({ root });
    assert.deepEqual(
      reading.records.find((record) => record.id === "test:libs").memberFiles.map((entry) => entry.file),
      [suite],
      "the folder's suites are the members, and the source module beside them owes nothing",
    );
    assert.equal(statusOf(reading, "test:libs"), "unproven_via_members");
    assert.deepEqual(codesFor(evaluateAgainst(root, []).findings, "test:libs"), ["no_red_proof"]);

    // Two paths is not the shape: the directory is an argument there, so nothing is derived from it.
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ ...manifest, scripts: { ...manifest.scripts, "test:libs": "bun test tools/lib tools/more" } }),
      "utf8",
    );
    git(root, "add", "package.json");
    assert.equal(statusOf(auditGateRedProofs({ root }), "test:libs"), "unassessed");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a workflow line that names a folder as an argument does not make a proof look executed", () => {
  const suite = "tools/lib/one.test.mjs";
  const root = makeTree(
    {
      "tools/check-a.mjs": gateSource(
        marker("inject", "an omitted action -> fixture_lane_missing_required_action", suite),
      ),
      [suite]:
        'import assert from "node:assert/strict";\n' +
        'assert.equal("fixture_lane_missing_required_action", "fixture_lane_missing_required_action");\n',
      // A report step that READS the folder: nothing here runs the suite, and expanding the mention would say it did.
      ".github/workflows/ci.yml":
        "jobs:\n  gates:\n    steps:\n      - run: node tools/scripts/report.mjs --root tools/lib\n",
    },
    {
      scripts: {
        "check:a": "node tools/check-a.mjs",
        "report:libs": "node tools/scripts/report.mjs --root tools/lib",
      },
    },
  );
  try {
    const reading = auditGateRedProofs({ root });
    assert.ok(
      reading.execution.unexecuted.some((entry) => entry.pointer === suite),
      "only a script that IS a runner over the folder runs what is beneath it",
    );
    assert.ok(codesFor(evaluateAgainst(root, []).findings, "check:a").includes("red_proof_nothing_runs"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The fifth question: is the injection CODE, or is it a sentence? Two gates carrying the same claim - one whose suite
// asserts the failure, one whose suite builds the string it asserts - must land in different buckets. This is the
// "toy assertion" the rule exists to refuse: a suite that checks its own replacement proves nothing about the gate.
test("a proof whose suite asserts the failure the claim names is executable; one that asserts its own string is prose", () => {
  const claim = marker(
    "inject",
    "a lane set that omits an action -> fixture_lane_missing_required_action",
    "tools/check-b.test.mjs",
  );
  const toy = [
    'import assert from "node:assert/strict";',
    // The marker itself names the failure. Read from a comment it would satisfy its own claim, which is why the suite's
    // CODE lines are the only place the failure may appear.
    "// red-proof: inject a lane set that omits an action -> fixture_lane_missing_required_action",
    'const parts = ["fixture", "lane", "missing"];',
    'assert.equal(parts.join("_"), "fixture_lane_missing");',
    "",
  ].join("\n");
  const root = makeTree(
    {
      "tools/check-a.mjs": gateSource(
        marker(
          "inject",
          "a lane set that omits an action -> fixture_lane_missing_required_action",
          "tools/check-a.test.mjs",
        ),
      ),
      "tools/check-b.mjs": gateSource(claim),
      "tools/check-b.test.mjs": toy,
    },
    {
      scripts: {
        "check:a": "node tools/check-a.mjs",
        "check:b": "node tools/check-b.mjs",
        falsifiers: "node --test tools/check-a.test.mjs tools/check-b.test.mjs",
      },
    },
  );
  try {
    const reading = auditGateRedProofs({ root });
    assert.deepEqual(reading.execution.counts, { gates: 2, executable: 1, prose: 1, noSuite: 0, unexecuted: 0 });
    assert.deepEqual(
      reading.execution.prose.map((entry) => entry.gate),
      ["check:b"],
      "the suite that asserts its own joined string is the prose proof",
    );
    const findings = evaluate({ reading, baseline: { gates: [] } }).findings;
    assert.deepEqual(codesFor(findings, "check:b"), ["red_proof_debt_undeclared"]);
    assert.deepEqual(codesFor(findings, "check:a"), [], "the suite that asserts the failure is executable");
    // The finding has to say which claim, or the operator has to guess which of several sentences to convert.
    assert.match(
      findings.find((finding) => finding.code === "red_proof_debt_undeclared").detail,
      /fixture_lane_missing/u,
    );
    assert.match(
      describeExecutionLine(reading.execution.counts),
      /executable 1 · proof is prose 1 · no falsifier suite 0/u,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The debt ledger for the reading above: recorded prose holds the ratchet, and a proof that becomes executable leaves
// a stale entry behind. Without the second half an entry could outlive the conversion it exists to force.
test("the execution baseline only shrinks: recorded prose holds, and a proof that becomes executable makes its entry stale", () => {
  const claim = marker(
    "inject",
    "a lane set that omits an action -> fixture_lane_missing_required_action",
    "tools/check-b.test.mjs",
  );
  const root = makeTree(
    {
      "tools/check-b.mjs": gateSource(claim),
      "tools/check-b.test.mjs": 'assert.equal(["fixture", "lane"].join("_"), "fixture_lane");\n',
    },
    { scripts: { "check:b": "node tools/check-b.mjs", falsifiers: "node --test tools/check-b.test.mjs" } },
  );
  const record = { prose: ["check:b"], unexecuted: [] };
  try {
    const held = evaluate({
      reading: auditGateRedProofs({ root, executionBaseline: record }),
      baseline: { gates: [] },
      executionBaseline: record,
    });
    assert.deepEqual(held.findings, []);
    assert.equal(held.heldProse, 1);
    // The line prints the recorded half beside the live half, or a reader subtracts two numbers and sees nothing.
    assert.match(
      describeExecutionLine({ ...auditGateRedProofs({ root }).execution.counts, baselined: held.heldProse }),
      /prose-only baselined 1/u,
    );

    writeFileSync(
      join(root, "tools/check-b.test.mjs"),
      'assert.equal(checkB("omitted"), "fixture_lane_missing_required_action");\n',
      "utf8",
    );
    const stale = evaluate({
      reading: auditGateRedProofs({ root, executionBaseline: record }),
      baseline: { gates: [] },
      executionBaseline: record,
    });
    assert.deepEqual(codesFor(stale.findings, "check:b"), ["execution_baseline_entry_stale"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The declared-debt convention, the shape `tools/source-reading-baseline.json` already uses: a gate that owes a
// falsifier states the reason and the condition that ends it in its OWN file, and the ledger keeps only the gates nobody
// has stated it for. Measured 2026-11-23, when the ledger held 72 bare ids whose only expiry was "when the last one is
// paid" - which is a debt nobody can see the end of and nobody owns.
test("a gate that owes a falsifier is undeclared until its own file states the reason and the expiry", () => {
  const claim = marker(
    "inject",
    "a lane set that omits an action -> fixture_lane_missing_required_action",
    "tools/check-b.test.mjs",
  );
  const reason = "the suite asserts the joined string the claim builds instead of the failure it names";
  const expiry = "when a case writes the omitted lane and asserts the code the gate then prints";
  const declaration = `// red-proof-debt: ${reason}\n// red-proof-expiry: ${expiry}\n`;
  const root = makeTree(
    {
      "tools/check-b.mjs": gateSource(claim),
      "tools/check-b.test.mjs": 'assert.equal(["fixture", "lane"].join("_"), "fixture_lane");\n',
    },
    { scripts: { "check:b": "node tools/check-b.mjs", falsifiers: "node --test tools/check-b.test.mjs" } },
  );
  try {
    // Nobody answered for it: the gate owes a falsifier and states nothing, and the finding carries the claim.
    const undeclared = evaluateAgainst(root, []).findings.find((finding) => finding.gate === "check:b");
    assert.equal(undeclared.code, "red_proof_debt_undeclared");
    assert.match(undeclared.detail, /fixture_lane_missing_required_action/u);

    // The declaration in the gate's own file IS the record: no ledger row, and the finding goes.
    writeFileSync(join(root, "tools/check-b.mjs"), gateSource(`${declaration}${claim}`), "utf8");
    git(root, "add", "tools/check-b.mjs");
    const reading = auditGateRedProofs({ root });
    assert.deepEqual(reading.redProofDebt.declared, ["check:b"]);
    assert.deepEqual(reading.redProofDebt.census, {
      owed: 1,
      declared: 1,
      recorded: 0,
      undeclared: 0,
      unanswered: 0,
      expired: 0,
    });
    assert.deepEqual(evaluateAgainst(root, []).findings, []);
    assert.match(
      describeRedProofDebtCensus(reading.redProofDebt.census),
      /gates that owe a falsifier 1 · declared 1 · recorded without a declaration 0/u,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The four ways a declaration stops being one a reviewer can act on, each seen red on its own judgement: a reason a
// word long, a date behind us, a pair left on a gate that owes nothing, and a ledger row the declaration has paid.
test("the declared debt fails by name: a one-word reason, a passed date, and a record that outlived the gate", () => {
  const ok = "the suite asserts the joined string instead of the failure the claim names";
  const when = "when a case writes the omitted lane and asserts the code the gate then prints";
  const today = new Date("2026-11-23T00:00:00Z");
  const declaration = (reason, expiry) => ({ reason, expiry });

  const thin = judgeRedProofDebt({
    owed: [{ gate: "check:a", declaration: declaration("none", when) }],
    today,
  });
  assert.deepEqual(
    thin.reasonMissing.map((entry) => entry.gate),
    ["check:a"],
    "a one-word reason is a marker, not a claim",
  );

  const passed = judgeRedProofDebt({ owed: [{ gate: "check:b", declaration: declaration(ok, "2026-01-01") }], today });
  assert.deepEqual(
    passed.expired.map((entry) => entry.gate),
    ["check:b"],
    "a date behind us is the review it asked for and nobody did",
  );

  const stale = judgeRedProofDebt({ declaring: [{ gate: "check:c", declaration: declaration(ok, when) }], today });
  assert.deepEqual(
    stale.rowStale.map((entry) => entry.gate),
    ["check:c"],
    "the pair outlived the falsifier gap it described",
  );

  const paid = judgeRedProofDebt({
    owed: [{ gate: "check:d", declaration: declaration(ok, when) }],
    baseline: new Set(["check:d"]),
    today,
  });
  assert.deepEqual(paid.declared, ["check:d"]);
  assert.deepEqual(
    paid.rowStale.map((entry) => entry.gate),
    ["check:d"],
    "the row is paid and must go",
  );

  // The buckets partition the population, so the census a reader adds up is the population it names.
  const censused = judgeRedProofDebt({
    owed: [
      { gate: "check:e", declaration: declaration(ok, when) },
      { gate: "check:f", declaration: declaration(null, null) },
    ],
    today,
  });
  assert.deepEqual(censused.census, { owed: 2, declared: 1, recorded: 0, undeclared: 1, unanswered: 0, expired: 0 });
});

// `proven_but_nothing_runs` used to be a row printed beside the verdict: a gate whose falsifier no script and no workflow
// runs was readable in principle and unread in practice. It is a finding now, naming the gate and the file.
test("a proof file no runner runs is a finding that names the gate, and a runner naming it makes the entry stale", () => {
  const claim = marker(
    "inject",
    "a lane set that omits an action -> fixture_lane_missing_required_action",
    "tools/check-a.test.mjs",
  );
  const scripts = { "check:a": "node tools/check-a.mjs" };
  const root = makeTree({ "tools/check-a.mjs": gateSource(claim) }, { scripts });
  try {
    const reading = auditGateRedProofs({ root });
    assert.deepEqual(
      reading.execution.unexecuted.map((entry) => entry.pointer),
      ["tools/check-a.test.mjs"],
      "no script and no workflow names the suite",
    );
    assert.match(describeExecutionLine({ ...reading.execution.counts, baselined: 0 }), /proof file nothing runs 1/u);
    const findings = evaluate({ reading, baseline: { gates: [] } }).findings;
    assert.deepEqual(codesFor(findings, "check:a"), ["red_proof_nothing_runs"]);
    assert.match(
      findings.find((finding) => finding.code === "red_proof_nothing_runs").detail,
      /tools\/check-a\.test\.mjs/u,
    );

    // Recording it holds the ratchet, and a runner that starts naming the file makes the record stale.
    const record = { prose: [], unexecuted: [{ gate: "check:a", pointer: "tools/check-a.test.mjs" }] };
    assert.deepEqual(evaluate({ reading, baseline: { gates: [] }, executionBaseline: record }).findings, []);
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ scripts: { ...scripts, falsifiers: "node --test tools/check-a.test.mjs" } }),
      "utf8",
    );
    git(root, "add", "package.json");
    const stale = evaluate({
      reading: auditGateRedProofs({ root }),
      baseline: { gates: [] },
      executionBaseline: record,
    });
    assert.deepEqual(codesFor(stale.findings, "check:a"), ["execution_baseline_entry_stale"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the real tree: every gate file reaches a record or the published complement, and this audit shows its own red proof", () => {
  const reading = auditGateRedProofs({ root: REPOSITORY_ROOT });
  const claimed = new Set(reading.records.flatMap((record) => record.entryFiles));
  // The rule for "this file is a gate" is the one `tools/lib/gate-population.mjs` owns, asked rather than re-spelled:
  // this filter used to carry its own copy, `check-*`-only, and in a tree whose population is widened to `audit-*` as
  // well it read 121 of 139 gate files and said nothing about the other 18.
  const onDisk = readdirSync(join(REPOSITORY_ROOT, "tools"))
    .filter(isGateFile)
    .map((name) => `tools/${name}`);
  // A gate file is either judged or published as one the index does not carry - never silently absent from both.
  const untrackedNotCounted = new Set(reading.population.untrackedNotCounted);
  assert.deepEqual(
    onDisk.filter(
      (file) => !claimed.has(file) && statusOf(reading, file) === undefined && !untrackedNotCounted.has(file),
    ),
    [],
  );
  const self = reading.records.find((record) => record.id === "audit:gate-red-proofs");
  assert.ok(self !== undefined, "the audit must derive itself from package.json like any other gate");
  assert.equal(self.status, "proven", "the audit's own red proof must be declared, not assumed");
  assert.ok(
    JSON.parse(readFileSync(join(REPOSITORY_ROOT, "package.json"), "utf8")).scripts["audit:gate-red-proofs"],
    "audit:gate-red-proofs must be a declared script",
  );
  // The census the summary line prints, read from the same run: a population of zero would agree with itself, so the
  // real tree must produce a non-empty reporting set and a count that is a subset of it.
  assert.ok(
    reading.zeroPopulationPass.reporting.length > 0,
    "no gate file prints a report, so the census measured nothing",
  );
  assert.deepEqual(
    reading.zeroPopulationPass.invisible.filter((file) => !reading.zeroPopulationPass.reporting.includes(file)),
    [],
  );
  // The fifth reading on the real tree: its three buckets partition the gates that carry a proof, and neither the
  // executable half nor the prose half may be a green zero - a reading that measured nothing agrees with itself.
  const execution = reading.execution.counts;
  assert.equal(execution.executable + execution.prose + execution.noSuite, execution.gates);
  assert.ok(execution.gates > 0, "no gate carries a proof, so the execution reading measured nothing");
  assert.ok(execution.executable > 0 && execution.prose + execution.noSuite > 0);
});

// Two lines print a population and both must say what the index removed from it. The first is the one an operator quotes,
// so its complement is a field printed at zero rather than a suffix that disappears; the census line's partition stays a
// partition, and the untracked term names gates that were removed from `examined` before it was computed, so it can never
// be one of its buckets.
test("both population lines name the complement the index removed, and it never enters the census partition", () => {
  const population = {
    total: 4,
    scripts: 3,
    gateFiles: 2,
    unclaimedByScript: 1,
    untrackedNotCounted: ["tools/check-planted.mjs", "tools/check-other.mjs"],
  };
  const fields = { proven: 1, held: 1, unproven: 1, unassessed: 1, unreadable: 0 };
  const first = describePopulationLine({ population, ...fields });
  assert.match(first, /population=4 /u);
  assert.match(
    first,
    / untracked_not_counted 2: tools\/check-other\.mjs, tools\/check-planted\.mjs$/u,
    "the summary line must name the files it is not counting",
  );
  assert.match(
    describePopulationLine({ population: { ...population, untrackedNotCounted: [] }, ...fields }),
    / untracked_not_counted 0$/u,
    "a zero complement is a reading that has to be printed, not an absence a reader fills in",
  );

  const census = describeGateCensus({
    examined: 4,
    withRedProof: 1,
    external: 1,
    recorded: 1,
    unreadable: 0,
    undeclared: 1,
    zeroPopulationPass: 0,
    untrackedNotCounted: population.untrackedNotCounted,
  });
  const partitionSum = ["with a red proof", "external", "declared without", "unreadable", "undeclared"]
    .map((label) => Number(new RegExp(`(?:^|· )${label} (\\d+)(?: ·|$)`, "u").exec(census)[1]))
    .reduce((total, count) => total + count, 0);
  assert.equal(partitionSum, 4, "the five buckets partition `examined`, complement and all");
  assert.match(
    census,
    / · untracked_not_counted 2: tools\/check-other\.mjs, tools\/check-planted\.mjs$/u,
    "the census line names the complement too",
  );
  // The sum is the assertion: a line whose five buckets do not add up is a throw, never a reading.
  assert.throws(
    () =>
      describeGateCensus({
        examined: 5,
        withRedProof: 1,
        external: 1,
        recorded: 1,
        unreadable: 0,
        undeclared: 1,
        zeroPopulationPass: 0,
      }),
    /census_does_not_reconcile:4:5/u,
  );
});

/**
 * A proof that IS an execution: a `*.mutation.mjs` suite overwrites the rule its gate enforces, runs the falsifier and
 * restores the file. The audit has to GO RED on the one whose mutation survives, because a surviving mutation means the
 * rule was never load-bearing - the exact claim a `red-proof:` comment makes by hand.
 */
const mutationSuite = (exitCode) =>
  `#!/usr/bin/env node\nconsole.log(${JSON.stringify(exitCode === 0 ? "all mutations caught" : "SOME MUTATIONS SURVIVED")});\nprocess.exit(${exitCode});\n`;

test("a mutation suite that survives is a finding naming its gate; the one that goes red stays clean", () => {
  const surviving = marker(
    "inject",
    "the lane guard removed -> fixture_lane_missing_required_action",
    "tools/check-survives.mutation.mjs",
  );
  const caught = marker(
    "inject",
    "the lane guard removed -> fixture_lane_missing_required_action",
    "tools/check-caught.mutation.mjs",
  );
  const root = makeTree({
    "tools/check-survives.mjs": gateSource(surviving),
    "tools/check-caught.mjs": gateSource(caught),
    "tools/check-survives.mutation.mjs": mutationSuite(1),
    "tools/check-caught.mutation.mjs": mutationSuite(0),
    "tools/check-survives.test.mjs":
      'import assert from "node:assert/strict";\n' +
      'export const probe = () => assert.equal("fixture_lane_missing_required_action", "fixture_lane_missing_required_action");\n',
    "tools/check-caught.test.mjs":
      'import assert from "node:assert/strict";\n' +
      'export const probe = () => assert.equal("fixture_lane_missing_required_action", "fixture_lane_missing_required_action");\n',
  });
  try {
    const reading = auditGateRedProofs({ root });
    const run = runRedProofEvidence({ root, reading });
    assert.ok(
      run.findings.some(
        (finding) =>
          finding.code === "red_proof_mutation_survived" && finding.gate === "tools/check-survives.mutation.mjs",
      ),
      `a mutation the gate survives is the gate not enforcing its rule: ${JSON.stringify(run.findings)}`,
    );
    assert.ok(
      !run.findings.some((finding) => finding.gate === "tools/check-caught.mutation.mjs"),
      "a mutation suite whose rules are all caught is the proof, not a finding",
    );
    assert.equal(run.census.mutation, 2);
    assert.equal(run.census.caught, 1);
    assert.equal(run.census.survived, 1);
    assert.match(describeMutationLine(run.census), /survived 1 · not measured 0/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a mutation suite that measured nothing is not a caught mutation", () => {
  const proof = marker(
    "inject",
    "the lane guard removed -> fixture_lane_missing_required_action",
    "tools/check-skipped.mutation.mjs",
  );
  const root = makeTree({
    "tools/check-skipped.mjs": gateSource(proof),
    "tools/check-skipped.mutation.mjs": mutationSuite(2),
    "tools/check-skipped.test.mjs":
      'import assert from "node:assert/strict";\n' +
      'export const probe = () => assert.equal("fixture_lane_missing_required_action", "fixture_lane_missing_required_action");\n',
  });
  try {
    const run = runRedProofEvidence({ root, reading: auditGateRedProofs({ root }) });
    assert.ok(
      run.findings.some(
        (finding) =>
          finding.code === "red_proof_mutation_not_measured" && finding.gate === "tools/check-skipped.mutation.mjs",
      ),
      `exit 2 says the suite skipped every case, which proves nothing: ${JSON.stringify(run.findings)}`,
    );
    assert.equal(run.census.caught, 0);
    assert.equal(run.census.notMeasured, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an executable claim whose suite this run does not execute is a finding naming the gate", () => {
  const proof = marker(
    "inject",
    "the lane guard removed -> fixture_lane_missing_required_action",
    "tools/check-unrun.test.cjs",
  );
  const root = makeTree({
    "tools/check-unrun.mjs": gateSource(proof),
    // A suite kind `--run` does not spawn: the claim reads as executable, so the run has to say it did not produce it.
    "tools/check-unrun.test.cjs":
      'const assert = require("node:assert/strict");\n' +
      'exports.probe = () => assert.equal("fixture_lane_missing_required_action", "fixture_lane_missing_required_action");\n',
  });
  try {
    const run = runRedProofEvidence({ root, reading: auditGateRedProofs({ root }) });
    assert.ok(
      run.findings.some(
        (finding) =>
          finding.code === "red_proof_run_not_covered" && finding.detail.includes("tools/check-unrun.test.cjs"),
      ),
      `"the suite exists" is not "the suite ran": ${JSON.stringify(run.findings)}`,
    );
    assert.equal(run.census.claimsNotCovered, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a run that executed no suite at all is a blocked reading, never a quiet pass", () => {
  const root = mkdtempSync(join(tmpdir(), "gamebuddy-red-proofs-empty-"));
  try {
    const run = runRedProofEvidence({ root, reading: { records: [] } });
    assert.ok(
      run.findings.some(
        (finding) => finding.code === "red_proof_run_population_empty" && finding.gate === "red-proof-run",
      ),
      "a zero population that agrees with itself is the shape this audit exists to refuse",
    );
    assert.equal(run.executed.length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
