/**
 * The red proof for `check-composed-root-is-derived.mjs`: a journey that writes the composed root itself fails the gate
 * and is named, and a journey that derives it does not.
 *
 * Both directions are driven through the gate's real entry point as a child process, because the verdict IS an exit code
 * and an output line - calling the scan directly would prove a function and not the gate.
 *
 * The probes are written into `dialogue-web/tests` for the live direction: that directory is the gate's population, and a
 * fixture elsewhere would prove a scan that never meets a journey. They are deliberately NOT named `*.spec.ts` - a
 * transient spec would join the parallel static zone's own journey populations for the milliseconds it exists, and the
 * suites that read that directory would report a file nobody meant to add. The population already includes helper `.ts`
 * files (`draft-surfaces.ts` is an offender today), so a helper probe is the same reading.
 *
 * This file does not spell either literal: the probes are assembled from the gate's own constants, so the suite is not
 * itself in the population it plants into, and no second copy of the vocabulary lives here.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { BOOTSTRAP_ROUTE, DEFAULT_ROOT, HAND_WRITTEN_CONTRACT, PACKAGE_ROOT } from "./check-composed-root-is-derived.mjs";

const GATE = join(dirname(fileURLToPath(import.meta.url)), "check-composed-root-is-derived.mjs");
const GATE_RELATIVE = "tests/check-composed-root-is-derived.mjs";
const SUMMARY = "composed_root_producer · examined ";
const OFFENDER = "  hand_written_root: ";
const RUN_TIMEOUT_MS = 120_000;

const toPosix = (path) => path.split(sep).join("/");
const uniqueToken = () => `${process.pid}-${Date.now().toString(36)}`;

/** One run of the real gate, with the exit code and both streams it produced. */
function runGate(root) {
  const argv = root === undefined ? [GATE] : [GATE, "--root", root];
  const run = spawnSync(process.execPath, argv, { cwd: PACKAGE_ROOT, encoding: "utf8", timeout: RUN_TIMEOUT_MS });
  assert.equal(run.error, undefined, `the gate could not be run: ${run.error?.message ?? "no error recorded"}`);
  return { code: run.status, stdout: run.stdout ?? "", stderr: run.stderr ?? "" };
}

const summaryOf = (stdout) => stdout.split("\n")[0];
const offendersOf = (stdout) =>
  stdout
    .split("\n")
    .filter((line) => line.startsWith(OFFENDER))
    .map((line) => line.slice(OFFENDER.length));

/** A journey that mounts a root it wrote itself: the defect, in the shape the migration is removing. */
const handWrittenJourney = () => `import { test } from "./frontend-coverage";
import { platform } from "./composed-reference-game-fixtures";

const root = {
  apiVersion: 1,
  build: { browserContract: "${HAND_WRITTEN_CONTRACT}", profileId: "gamebuddy.composed.probe" },
  platform,
};

test("probe", async ({ page }) => {
  await page.route("**/api/${BOOTSTRAP_ROUTE}", (route) => route.fulfill(JSON.stringify(root)));
});
`;

/** A journey that mounts the fixture's root: the shape every journey is being migrated to. */
const derivedJourney = () => `import { test } from "./frontend-coverage";
import { composedRootFixture, jsonOk } from "./composed-reference-game-fixtures";

test("probe", async ({ page }) => {
  await page.route("**/api/${BOOTSTRAP_ROUTE}", (route) => route.fulfill(jsonOk(composedRootFixture())));
});
`;

/** A file that names the mount route and nothing else, so the scan is proven to read what is on disk. */
const unrelatedFile = () => `export const note = "this file mounts nothing";\n`;

/** Runs `body` with `files` written into `directory`, and removes every one of them afterwards. */
function withFiles(directory, files, body) {
  const written = Object.entries(files).map(([name, text]) => {
    const path = join(directory, name);
    writeFileSync(path, text, "utf8");
    return path;
  });
  try {
    return body(written);
  } finally {
    for (const path of written) rmSync(path, { force: true });
  }
}

function withTemporaryDirectory(body) {
  const directory = mkdtempSync(join(tmpdir(), "gamebuddy-composed-root-"));
  try {
    return body(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("composed-root.1: the live test tree is the population, and every finding is grounded in the file it names", (t) => {
  const run = runGate();
  const named = offendersOf(run.stdout);
  const summary = summaryOf(run.stdout);
  const parsed = /^composed_root_producer · examined (\d+) spec\(s\) · hand-written (\d+)$/u.exec(summary);
  assert.ok(
    parsed !== null,
    `the summary line is not the one this gate declares: ${JSON.stringify(summary)}\n${run.stdout}`,
  );
  const examined = Number(parsed[1]);
  assert.ok(examined > 0, `the live population is 0, so this gate measured nothing:\n${run.stdout}`);
  assert.equal(
    Number(parsed[2]),
    named.length,
    "the summary's hand-written count and the lines it prints are the same fact",
  );
  assert.ok(examined >= named.length, "an offender is a member of the population it was found in");
  assert.equal(
    run.code,
    named.length > 0 ? 1 : 0,
    `exit ${run.code} does not follow from ${named.length} hand-written root(s):\n${run.stdout}`,
  );
  for (const path of named) {
    const file = resolve(PACKAGE_ROOT, path);
    const text = readFileSync(file, "utf8");
    assert.ok(text.includes(BOOTSTRAP_ROUTE), `${path} is named as an offender but does not mount the composed root`);
    assert.ok(text.includes(HAND_WRITTEN_CONTRACT), `${path} is named as an offender but does not spell the contract`);
  }
  assert.ok(
    run.stdout.includes(`  not examined: ${GATE_RELATIVE} `),
    "the gate must say that it is the one file it does not examine - it carries both literals itself",
  );
  assert.equal(
    named.includes(GATE_RELATIVE),
    false,
    "a census that examines its own vocabulary reports its own two literals as a hand-written root",
  );
  assert.equal(
    named.some((path) => path.endsWith("check-composed-root-is-derived.test.mjs")),
    false,
    "this suite assembles its probes from the gate's constants, so the suite is not in the population it plants into",
  );
  t.diagnostic(`composed-root.1: ${summary.trim()}`);
});

test("composed-root.2 (planted): a journey that writes the root by hand is named, and the gate exits 1", (t) => {
  const name = `composed-root-probe-${uniqueToken()}.ts`;
  withFiles(DEFAULT_ROOT, { [name]: handWrittenJourney() }, ([file]) => {
    const run = runGate();
    const named = offendersOf(run.stdout);
    assert.equal(run.code, 1, `a hand-written composed root must fail the gate:\n${run.stdout}${run.stderr}`);
    assert.ok(
      named.includes(toPosix(relative(PACKAGE_ROOT, file))),
      `the gate named ${JSON.stringify(named)}, which does not include the planted ${name}:\n${run.stdout}`,
    );
  });
  const after = runGate();
  assert.equal(
    offendersOf(after.stdout).some((path) => path.endsWith(name)),
    false,
    "the planted file is gone, and the gate no longer names it - the reading follows the directory, not a list",
  );
  t.diagnostic(`composed-root.2: ${name} named by the live scan and gone again after removal`);
});

test("composed-root.3 (planted): a journey that derives its root is not named", (t) => {
  const name = `composed-root-probe-${uniqueToken()}.ts`;
  withFiles(DEFAULT_ROOT, { [name]: derivedJourney() }, ([file]) => {
    // The exit code of this run belongs to the live tree - the gate is red while any journey still copies the root - so
    // the reading asserted here is the one that separates the two directions: whether THIS file is named.
    const run = runGate();
    assert.equal(
      offendersOf(run.stdout).includes(toPosix(relative(PACKAGE_ROOT, file))),
      false,
      `a journey that calls composedRootFixture( was named as a hand-written root:\n${run.stdout}`,
    );
  });
  t.diagnostic(`composed-root.3: ${name} not named while it mounted composedRootFixture(`);
});

test("composed-root.4 (planted, isolated): the two directions as exit codes", (t) => {
  withTemporaryDirectory((directory) => {
    withFiles(directory, { "hand-written.ts": handWrittenJourney() }, ([file]) => {
      const run = runGate(directory);
      assert.equal(run.code, 1, `an isolated tree with one hand-written root must exit 1:\n${run.stdout}`);
      assert.equal(summaryOf(run.stdout), `${SUMMARY}1 spec(s) · hand-written 1`);
      assert.deepEqual(offendersOf(run.stdout), [toPosix(file)], "the offender line names the file that copied the root");
    });
  });
  withTemporaryDirectory((directory) => {
    withFiles(directory, { "derived.ts": derivedJourney() }, () => {
      const run = runGate(directory);
      assert.equal(run.code, 0, `a tree where every journey derives its root must exit 0:\n${run.stdout}`);
      assert.equal(summaryOf(run.stdout), `${SUMMARY}1 spec(s) · hand-written 0`);
      assert.deepEqual(offendersOf(run.stdout), [], "nothing is named when nothing copies the root");
    });
  });
  t.diagnostic("composed-root.4: isolated hand-written -> exit 1, isolated derived -> exit 0");
});

test("composed-root.5: an empty or missing population fails, and the line says which zero it is", (t) => {
  withTemporaryDirectory((directory) => {
    withFiles(directory, { "unrelated.ts": unrelatedFile() }, () => {
      const run = runGate(directory);
      assert.equal(run.code, 1, `a population of 0 must fail rather than pass:\n${run.stdout}`);
      assert.equal(summaryOf(run.stdout), `${SUMMARY}0 spec(s) · hand-written 0`);
      assert.match(run.stdout, /^ {2}blocked_zero: /mu, `the zero is a blocking one and must say so:\n${run.stdout}`);
    });
  });
  const missing = join(tmpdir(), `gamebuddy-composed-root-missing-${uniqueToken()}`);
  const run = runGate(missing);
  assert.equal(run.code, 1, `a root that is not there must fail rather than pass:\n${run.stdout}`);
  assert.equal(summaryOf(run.stdout), `${SUMMARY}0 spec(s) · hand-written 0`);
  assert.match(run.stdout, /^ {2}not_measured: /mu, `a missing directory is a missing prerequisite:\n${run.stdout}`);
  t.diagnostic(`composed-root.5: ${run.stdout.split("\n").filter(Boolean).join(" | ")}`);
});

test("composed-root.6: a root argument that names no directory is refused instead of scanned as the default", () => {
  const run = spawnSync(process.execPath, [GATE, "--root", "--quiet"], { cwd: PACKAGE_ROOT, encoding: "utf8" });
  assert.equal(run.status, 2, "an unusable argument is refused with usage, not silently measured as the live tree");
  assert.match(run.stderr, /^usage: node tests\/check-composed-root-is-derived\.mjs/u);
  assert.equal(run.stdout, "", "a refusal prints no reading");
});
