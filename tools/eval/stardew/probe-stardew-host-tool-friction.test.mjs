import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { REASON_FAMILIES } from "../../../gates/data/check-live-run-tool-refusals.mjs";
import { BLIND_EVAL_BLOCKED_FAMILIES } from "./host-tool-blind-eval.mjs";
import { blindEvalCoverageLines, latestWindowLines, mineSessions } from "./probe-stardew-host-tool-friction.mjs";

const PROBE = fileURLToPath(new URL("./probe-stardew-host-tool-friction.mjs", import.meta.url));

const corpora = [];

after(async () => {
  await Promise.all(corpora.map((dir) => rm(dir, { recursive: true, force: true })));
});

/**
 * ONE RUN ROOT, written the way a run writes it: a launch receipt carrying the instant it started, and one session record
 * under `…/sessions/` carrying the tool calls it made.
 *
 * The receipt is what `runStartedAtMs` reads, so recency in these fixtures is the receipt's own number and not the mtime of
 * a temp directory - a test that ordered runs by mtime would measure the filesystem, not the window.
 */
async function writeRun(corpus, name, startedAtMs, codes) {
  const root = join(corpus, name);
  const sessions = join(root, "runtime-root", "contexts", "ctx", "surface-sessions", "game-1", "sessions");
  await mkdir(sessions, { recursive: true });
  await writeFile(
    join(root, "launch.json"),
    `${JSON.stringify({ schema: "gamebuddy-live-run-launch/v1", kind: "fixture", startedAtMs })}\n`,
    "utf8",
  );
  const turn = (id, args) => ({
    type: "message",
    message: { role: "assistant", content: [{ type: "toolCall", id, name: "stardew_plan_work", arguments: args }] },
  });
  const answer = (id, details) => ({
    type: "message",
    message: {
      role: "toolResult",
      toolCallId: id,
      toolName: "stardew_plan_work",
      details,
      content: [{ type: "text", text: JSON.stringify(details) }],
    },
  });
  // One accepted call per run, so a run that published no reason code is still MEASURED: absence of codes in a measured run
  // is the genuine zero the window must be able to print, and a run with no assistant turn is the `not_measured` beside it.
  const entries = [
    turn("call_ok", { intent: "look", script: "snapshot" }),
    answer("call_ok", { planStatus: "compiled", accepted: true, acceptedStepsCount: 1, droppedCount: 0 }),
  ];
  codes.forEach((code, index) => {
    const id = `call_${String(index)}`;
    entries.push(
      turn(id, { intent: "fixture", script: "const x = 1;" }),
      answer(id, { planStatus: "refused", accepted: false, reasonCode: code }),
    );
  });
  await writeFile(
    join(sessions, "session.jsonl"),
    `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`,
    "utf8",
  );
  return root;
}

/** A corpus of run roots under one temporary archive directory, in the order the runs happened. */
async function corpusOf(runs) {
  const corpus = await mkdtemp(join(tmpdir(), "probe-friction-corpus-"));
  corpora.push(corpus);
  const base = 1_764_000_000_000;
  for (const [index, run] of runs.entries())
    await writeRun(corpus, `run-${String(index + 1)}`, base + index * 60_000, run.codes);
  return corpus;
}

/** The window over a corpus, read the way the CLI reads it and with the archive blocks kept off the test's stdout. */
function windowOver(corpus, latest) {
  const mined = mineSessions(corpus, { write: () => {} });
  const lines = latestWindowLines({ runs: mined.runs, latest, examined: mined.examined });
  const row = (code) => lines.find((line) => line.includes(` ${code}  (was `));
  return { lines, text: lines.join("\n"), row };
}

const OLD_AND_NEW = [
  { codes: ["legacy_only_code", "shared_code", "shared_grown_code", "shared_shrinking_code", "shared_shrinking_code"] },
  { codes: ["legacy_only_code"] },
  { codes: ["fresh_only_code", "shared_code", "shared_grown_code", "shared_shrinking_code"] },
  { codes: ["fresh_only_code", "shared_grown_code"] },
];

/**
 * A CODE THAT ONLY THE OLD RUNS PUBLISHED IS `gone`, ONE THAT ONLY THE NEW ONES PUBLISHED IS `new`, AND ONE PRESENT IN
 * BOTH IS NOT A DELTA.
 *
 * THE DEFECT THIS EXISTS FOR, measured by the repo owner on 2026-12-11: the lifetime ranking put `outside_the_submitted_snapshot`
 * (a shape the runs stopped hitting months ago) at the top while the live friction - `active_plan_in_flight`,
 * `plan_script_empty_no_builder_call`, `tool_call_error` - sat inside the same totals. A window makes the two readable apart:
 * these five codes are one run pair's worth of movement, and the assertion is that each lands in its own class rather than
 * that the window merely prints something.
 */
test("the window reads a dead code as gone, a live one as new, and a code in both as unchanged", async () => {
  const corpus = await corpusOf(OLD_AND_NEW);
  const { lines, text, row } = windowOver(corpus, 2);

  assert.match(
    lines[0],
    /^latest window: last 2 run\(s\) of 4 measured · examined 4 run\(s\) · 0 carried no session record/u,
    "the population is printed beside the window, and every discovered run was measured here",
  );
  assert.match(text, /^\s+2\s+\+2\s+new\s+fresh_only_code\s+\(was 0\)$/mu, "published by the newest runs only");
  assert.match(text, /^\s+0\s+-2\s+gone\s+legacy_only_code\s+\(was 2\)$/mu, "published by the oldest runs only");
  assert.match(text, /^\s+2\s+\+1\s+grown\s+shared_grown_code\s+\(was 1\)$/mu, "more of it in the new window");
  assert.match(text, /^\s+1\s+-1\s+shrank\s+shared_shrinking_code\s+\(was 2\)$/mu, "less of it, but still live");
  assert.match(text, /^\s+1\s+0\s+unchanged\s+shared_code\s+\(was 1\)$/mu, "the same count in both windows");
  assert.equal(row("legacy_only_code").includes("gone"), true, "the row names the class, not just the number");

  const listed = lines.filter((line) => /^ {4}\d{4}-/u.test(line));
  assert.equal(listed.length, 2, "the last 2 runs are listed, not all four");
  assert.ok(listed[0].includes("/run-4  "), `newest first, got ${listed[0]}`);
  assert.ok(listed[1].includes("/run-3  "), `then the one before it, got ${listed[1]}`);
});

/**
 * A WINDOW WITH NO BASELINE IS `not_measured`, NOT A WINDOW WHERE EVERYTHING IS `new`.
 *
 * This is the reading that would make the feature lie: with one window there is no "before", and a report that called all
 * of its codes new would be exactly as useless as the lifetime total it replaced - a shape would climb the ranking the first
 * time anyone ran `--latest` over a short population.
 */
test("a window with no run before it says not_measured instead of calling every code new", async () => {
  const corpus = await corpusOf(OLD_AND_NEW.slice(2));
  const { text } = windowOver(corpus, 2);

  assert.match(
    text,
    /delta: not_measured — 0 measured run\(s\) precede the window and 2 were requested as a baseline/u,
  );
  assert.doesNotMatch(text, /^\s+\d+\s+\+\d+\s+new\s+\w+\s+\(was/u, "nothing is classed without a window to compare");
});

/** Both windows measured and neither published a code is a GENUINE ZERO, and it says so with the population it examined. */
test("a window whose runs published no reason code at all is a genuine zero with its population", async () => {
  const corpus = await corpusOf([{ codes: [] }, { codes: [] }]);
  const { text } = windowOver(corpus, 1);

  assert.match(text, /\(no such reason code: examined 2 run\(s\) in both windows and neither published one\)/u);
});

/** The CLI wiring, because `--latest` is a flag a reader types: the option must reach the window and the population line. */
test("--mine-sessions --latest prints the population, the window and the delta", async () => {
  const corpus = await corpusOf(OLD_AND_NEW);
  const run = spawnSync(process.execPath, [PROBE, "--mine-sessions", corpus, "--latest", "2"], {
    encoding: "utf8",
  });

  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^examined 4 run\(s\) under /mu);
  assert.match(run.stdout, /^latest window: last 2 run\(s\) of 4 measured · examined 4 run\(s\)/mu);
  assert.match(run.stdout, /^ {2}delta \(latest − preceding\)/mu);
  assert.match(run.stdout, /new\s+fresh_only_code\s+\(was 0\)/u);
  assert.match(run.stdout, /gone\s+legacy_only_code\s+\(was 2\)/u);
});

test("--latest rejects a window that is not a positive integer", async () => {
  const corpus = await corpusOf(OLD_AND_NEW.slice(0, 2));
  const run = spawnSync(process.execPath, [PROBE, "--mine-sessions", corpus, "--latest", "0"], { encoding: "utf8" });

  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /--latest_needs_a_positive_integer:0/u);
});

/**
 * THE COVERAGE TABLE SAYS WHY A FAMILY IS UNCOVERED, WHICH IS THE HALF `NOT COVERED` WAS MISSING.
 *
 * `tool_call_error` is the largest family the mine ranks and no scenario can declare it: the code is written for a tool
 * result Pi refused before the tool ran. A `NOT COVERED` row leaves a reader unable to tell "nobody wrote the scenario" from
 * "no scenario could", so the blocked declaration - with the producer that would have to publish it - is printed beside it.
 */
test("a family the surface cannot produce reads blocked with its producer, and an uncovered one stays NOT COVERED", () => {
  const lines = blindEvalCoverageLines(
    [
      { family: "tool_call_error", count: 28266, top: [{ code: "tool_call_error", count: 28266 }] },
      { family: "unclassified", count: 1998, top: [{ code: "tool_refused_unspecified", count: 1516 }] },
    ],
    "fixture archive",
  );
  const text = lines.join("\n");

  assert.match(text, /tool_call_error .*← blocked, see below/u);
  assert.doesNotMatch(text, /tool_call_error.*NOT COVERED/u);
  assert.match(text, /^ {2}blocked tool_call_error: shape /mu);
  assert.match(text, /^ {4}producer: .*pi-coding-agent/mu);
  assert.match(text, /^ {4}what would unblock it: /mu);
  assert.match(text, /unclassified .*← NOT COVERED/u);
  assert.match(text, /covered 0 · blocked 1 · uncovered 1/u);
});

/** A blocked family id must be one the gate's own prefix table names, or the declaration describes a family nobody ranks. */
test("every blocked family is one the reason-code table knows", () => {
  const known = new Set(REASON_FAMILIES.map((family) => family.id));
  for (const family of Object.keys(BLIND_EVAL_BLOCKED_FAMILIES)) {
    assert.ok(known.has(family), `blocked family not in REASON_FAMILIES: ${family}`);
    assert.notEqual(
      family,
      "unclassified",
      "the catch-all cannot be a blocked family: it would block every unknown code",
    );
  }
});

test("export only rising codes, without replacing an existing result", async () => {
  const corpus = await corpusOf([{ codes: ["plan_script_gone"] }, { codes: ["plan_script_empty_no_builder_call"] }]);
  const path = join(corpus, "out.json");
  const run = () =>
    spawnSync(process.execPath, [PROBE, "--mine-sessions", corpus, "--latest", "1", "--export-repros", path], {
      encoding: "utf8",
    });
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /"exported":1/);
  assert.notEqual(run().status, 0);
});
