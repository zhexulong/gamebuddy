// red-proof: history  the duplicate-key test as it shipped at 39588596 (`host/src/local-stardew-bridge.test.ts:864`)
//   replayed through `auditTestAwaitDeadlines` -> `await_without_deadline:...:864:disconnected` and status `failed`.
// red-proof: fixture  a bare `await disconnected` -> one finding named by file and expression; the same await raced
//   against a `setTimeout` deadline -> none.
// red-proof: fixture  `await events.once(child, "exit")` with no race -> one finding; raced -> none (the transport
//   spelling the gate's first population left out).
// red-proof: fixture  a gate falsifier and a dialogue-web zone await a listener -> both are in the population now, and
//   the ledger holds a recorded wait while a new one is red and a stale row fails.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";

import { auditTestAwaitDeadlines, evaluateAwaitDeadlines } from "./check-test-await-deadlines.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const REPOSITORY_ROOT = repositoryRoot(import.meta.url);
const GATE = join(REPOSITORY_ROOT, "gates", "data", "check-test-await-deadlines.mjs");

/** One throwaway root holding the given test files, keyed by their path inside it. */
function rootWith(files) {
  const root = mkdtempSync(join(tmpdir(), "test-await-deadlines-"));
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), contents, "utf8");
  }
  return root;
}

/** The reading for one fixture, with the root removed again. */
function readingFor(files) {
  const root = rootWith(files);
  try {
    return auditTestAwaitDeadlines({ root });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** The gate CLI over a fixture root: what an operator sees, including the exit status. */
function runGate(root, ...flags) {
  const result = spawnSync(process.execPath, [GATE, "--root", root, "--json", ...flags], { encoding: "utf8" });
  return {
    status: result.status,
    report: JSON.parse(String(result.stdout).trim().split("\n").at(-1)),
    stderr: String(result.stderr),
  };
}

/** A client whose listener the test awaits, written once so each case varies only in how it waits. */
const LISTENER_PROMISE = [
  "  const disconnected = new Promise<{ state: string }>((resolvePromise) =>",
  "    client.onConnectionFact(resolvePromise),",
  "  );",
];

/**
 * The defect itself: the promise a listener settles is awaited bare. This is the shape that cost 600 s of every host
 * suite run, and the finding has to name the member - the file and the expression - because "1 await without a
 * deadline" is a number a reader cannot act on.
 */
test("a listener await with no deadline is named with its file and the promise it awaits", () => {
  const reading = readingFor({
    "host/src/bare.test.ts": [
      "const connect = async () => undefined;",
      ...LISTENER_PROMISE,
      "await disconnected;",
    ].join("\n"),
  });
  assert.deepEqual(
    reading.findings.map((finding) => finding.detail),
    ["await_without_deadline:host/src/bare.test.ts:5:disconnected"],
  );
  assert.deepEqual(
    reading.findings.map((finding) => finding.key),
    ["await_without_deadline::host/src/bare.test.ts::disconnected"],
    "the key is the file and the awaited expression, never the line number",
  );
  assert.equal(reading.withDeadline, 0);
});

/** The sanctioned shape in this tree: the fact is raced against a timer that rejects when it never arrives. */
test("a listener await raced against a setTimeout deadline is not a finding", () => {
  const reading = readingFor({
    "host/src/raced.test.ts": [
      ...LISTENER_PROMISE,
      "await Promise.race([",
      "  disconnected,",
      '  new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error("fact_timeout")), 1_000)),',
      "]);",
    ].join("\n"),
  });
  assert.deepEqual(reading.findings, []);
  assert.equal(reading.withDeadline, 1);
});

/** A timeout promise the test assigned to an identifier is still the timer raced beside the listener promise. */
test("a deadline promise held in an identifier bounds the race it sits in", () => {
  const reading = readingFor({
    "host/src/identifier-timeout.test.ts": [
      ...LISTENER_PROMISE,
      "const timeout = new Promise((_resolve, reject) =>",
      '  setTimeout(() => reject(new Error("fact_timeout")), 1_000),',
      ");",
      "await Promise.race([disconnected, timeout]);",
    ].join("\n"),
  });
  assert.deepEqual(reading.findings, []);
  assert.equal(reading.withDeadline, 1);
});

/** A promise that sets its own timeout at construction already bounds itself: nothing to race. */
test("a new Promise that sets its own timeout while it waits is not a finding", () => {
  const reading = readingFor({
    "host/src/construction.test.ts": [
      "const disconnected = new Promise<{ state: string }>((resolvePromise, _reject) => {",
      '  setTimeout(() => resolvePromise({ state: "timeout" }), 1_000);',
      "  client.onConnectionFact(resolvePromise);",
      "});",
      "await disconnected;",
    ].join("\n"),
  });
  assert.deepEqual(reading.findings, []);
  assert.equal(reading.withDeadline, 1);
});

/**
 * `timeout(5_000).then(() => { throw … })` is how this repository already races a child process's exit, and a local
 * deadline wrapper is how the bridge tests bound a fact: both are deadlines, followed through one hop.
 */
test("a local function that builds the timer is a deadline, and a local wrapper around the promise is one too", () => {
  const helper = readingFor({
    "host/scripts/helper.test.mjs": [
      "const timeout = (ms) => new Promise((resolveTimeout) => setTimeout(resolveTimeout, ms));",
      "const disconnected = new Promise((resolvePromise) => client.onConnectionFact(resolvePromise));",
      "await Promise.race([disconnected, timeout(1_000).then(() => { throw new Error('fact_timeout'); })]);",
    ].join("\n"),
  });
  assert.deepEqual(helper.findings, []);
  assert.equal(helper.withDeadline, 1);

  const wrapper = readingFor({
    "host/src/wrapper.test.ts": [
      "function factWithinDeadline<T>(pending: Promise<T>, factName: string): Promise<T> {",
      "  return Promise.race([",
      "    pending,",
      "    new Promise<never>((_resolve, reject) => {",
      "      setTimeout(() => reject(new Error(`${factName}_timeout`)), 5_000).unref();",
      "    }),",
      "  ]);",
      "}",
      ...LISTENER_PROMISE,
      'await factWithinDeadline(disconnected, "connection_fact");',
    ].join("\n"),
  });
  assert.deepEqual(wrapper.findings, []);
  assert.equal(wrapper.withDeadline, 1);
});

/** `node:timers/promises` is a timer source too, and the file's own import is what says so. */
test("a timer imported from node:timers/promises bounds the race", () => {
  const reading = readingFor({
    "host/src/imported.test.ts": [
      'import { setTimeout as delay } from "node:timers/promises";',
      ...LISTENER_PROMISE,
      "await Promise.race([",
      "  disconnected,",
      "  delay(1_000).then(() => {",
      '    throw new Error("fact_timeout");',
      "  }),",
      "]);",
    ].join("\n"),
  });
  assert.deepEqual(reading.findings, []);
  assert.equal(reading.withDeadline, 1);
});

/** A `Promise.race` that races two facts and no timer bounds nothing, so it is still a finding. */
test("a race between two listener promises and no timer is still a finding", () => {
  const reading = readingFor({
    "host/src/two-facts.test.ts": [
      ...LISTENER_PROMISE,
      "const received = new Promise<{ fact: string }>((resolvePromise) =>",
      "  client.onFact(resolvePromise),",
      ");",
      "await Promise.race([disconnected, received]);",
    ].join("\n"),
  });
  assert.deepEqual(
    reading.findings.map((finding) => finding.key),
    ["await_without_deadline::host/src/two-facts.test.ts::Promise.race([disconnected, received])"],
  );
  assert.equal(reading.withDeadline, 0, "a race between two facts and no timer bounds neither of them");
});

/**
 * The transport-level spelling the gate's first population left out by name: `events.once(emitter, "event")`. It is the
 * same hang on an object the test owns, so it is judged by the same rule - unbounded is a finding, raced is not.
 */
test("events.once is a listener promise: unbounded is a finding and raced is not", () => {
  const unbounded = readingFor({
    "host/scripts/once.test.mjs": [
      'import { once } from "node:events";',
      'const child = spawn("node", ["-e", ""]);',
      'await once(child, "exit");',
    ].join("\n"),
  });
  assert.deepEqual(
    unbounded.findings.map((finding) => finding.detail),
    ['await_without_deadline:host/scripts/once.test.mjs:3:once(child, "exit")'],
  );

  const raced = readingFor({
    "host/scripts/once-raced.test.mjs": [
      'import { once } from "node:events";',
      'const child = spawn("node", ["-e", ""]);',
      "await Promise.race([",
      '  once(child, "exit"),',
      '  new Promise((_resolve, reject) => setTimeout(() => reject(new Error("exit_timeout")), 5_000)),',
      "]);",
    ].join("\n"),
  });
  assert.deepEqual(raced.findings, []);
  assert.equal(raced.withDeadline, 1);
});

/** The population is the maintained one: a gate falsifier and a dialogue-web zone are judged, not only the Host. */
test("the population is every maintained script test, so a gate falsifier and a dialogue-web zone are judged", () => {
  const reading = readingFor({
    "gates/data/check-something.test.mjs":
      "const pending = new Promise((resolvePending) => client.onFact(resolvePending));\nawait pending;\n",
    "dialogue-web/tests/zone.test.mjs":
      "const pending = new Promise((resolvePending) => client.onFact(resolvePending));\nawait pending;\n",
  });
  assert.deepEqual(reading.findings.map((finding) => finding.file).sort(), [
    "dialogue-web/tests/zone.test.mjs",
    "gates/data/check-something.test.mjs",
  ]);
});

/** Prose is not code, and an empty population blocks rather than passing. */
test("a comment that spells the bare await is not the await, and an empty population blocks", () => {
  const reading = readingFor({
    "host/src/comment.test.ts": [
      "/**",
      " * This used to hang: `assert.deepEqual(await disconnected, ...)` with no deadline.",
      " */",
      "test('x', async () => {",
      "  await new Promise<void>((resolveLocked) => setImmediate(resolveLocked));",
      "});",
    ].join("\n"),
  });
  assert.deepEqual(reading.findings, []);
  assert.deepEqual(reading.awaits, []);
  assert.equal(reading.files, 1, "the file was read; it simply awaits nothing a listener settles");
});

/** The ledger is the ratchet: a recorded wait is held, a new one is red, and a record that is gone is stale. */
test("the ledger holds a recorded wait, reddens a new one, and names a record that is gone", () => {
  const reading = readingFor({
    "host/src/bare.test.ts": [...LISTENER_PROMISE, "await disconnected;"].join("\n"),
  });
  const recorded = reading.findings.map((finding) => finding.key);
  const held = evaluateAwaitDeadlines({ reading, ledger: { recorded: new Set(recorded) } });
  assert.equal(held.status, "passed");
  assert.equal(held.held, 1);

  const fresh = evaluateAwaitDeadlines({ reading, ledger: { recorded: new Set() } });
  assert.equal(fresh.status, "failed");
  assert.deepEqual(fresh.findings, ["await_without_deadline:host/src/bare.test.ts:4:disconnected"]);

  const stale = evaluateAwaitDeadlines({
    reading: { ...reading, findings: [] },
    ledger: { recorded: new Set(["await_without_deadline::host/src/gone.test.ts::gone"]) },
  });
  assert.equal(stale.status, "failed");
  assert.deepEqual(stale.findings, ["baseline_stale_entry:await_without_deadline::host/src/gone.test.ts::gone"]);
});

/** The three answers the CLI can give, on fixture roots: passed, failed on a violation, blocked on nothing to measure. */
test("the CLI exits 0 for a tree whose waits all carry a deadline, 1 naming the await, and 2 when it measured nothing", () => {
  const clean = rootWith({
    "host/src/raced.test.ts": [
      ...LISTENER_PROMISE,
      "await Promise.race([",
      "  disconnected,",
      '  new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error("fact_timeout")), 1_000)),',
      "]);",
    ].join("\n"),
  });
  const dirty = rootWith({ "host/src/bare.test.ts": [...LISTENER_PROMISE, "await disconnected;"].join("\n") });
  const empty = mkdtempSync(join(tmpdir(), "test-await-deadlines-empty-"));
  try {
    assert.equal(runGate(clean).status, 0);
    const failed = runGate(dirty);
    assert.equal(failed.status, 1);
    assert.deepEqual(failed.report.findings, ["await_without_deadline:host/src/bare.test.ts:4:disconnected"]);
    const blocked = runGate(empty);
    assert.equal(blocked.status, 2);
    assert.equal(blocked.report.status, "blocked");
    assert.equal(blocked.report.examined, 0);
    assert.match(blocked.stderr, /no test file was read/u);
  } finally {
    for (const root of [clean, dirty, empty]) rmSync(root, { recursive: true, force: true });
  }
});

/**
 * The real history this gate exists for: the duplicate-key test as it stood at 39588596, the commit whose message says
 * the frame "no longer [is] refused". Replayed rather than synthesised, so the case cannot drift into a fixture nobody
 * ever wrote; `t.skip` when this checkout cannot read the revision, because an unreadable pin is not a pass.
 */
test("the pre-fix duplicate-key test is red on the await that cost 600 s of every suite run", (t) => {
  let source;
  try {
    source = execFileSync("git", ["show", "39588596:host/src/local-stardew-bridge.test.ts"], {
      cwd: REPOSITORY_ROOT,
      encoding: "utf8",
    });
  } catch (error) {
    t.skip(`39588596 is not readable from this checkout: ${String(error?.message ?? error).split("\n")[0]}`);
    return;
  }
  const reading = readingFor({ "host/src/local-stardew-bridge.test.ts": source });
  const details = reading.findings.map((finding) => finding.detail);
  assert.ok(
    details.includes("await_without_deadline:host/src/local-stardew-bridge.test.ts:864:disconnected"),
    `the duplicate-key await is named by line: ${details.join(" · ")}`,
  );
  assert.deepEqual(reading.without, reading.awaits, "every listener await in that revision is unraced");
});
