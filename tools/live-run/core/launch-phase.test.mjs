import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createLaunchPhaseLog, readLaunchPhaseHandover, writeLaunchPhaseHandover } from "./launch-phase.mjs";

function scratch() {
  return mkdtempSync(join(tmpdir(), "launch-phase-"));
}

/**
 * The handover is a diagnostic, and on 2026-11-21 it killed two launches in a row: a Windows rename onto a path another
 * process held open throws `EPERM`, and `writeLaunchPhaseHandover` let it out. These pin the two properties that make
 * that impossible again - it always lands a readable document, and it leaves no `.tmp` behind.
 */
test("a_handover_lands_a_readable_document_and_leaves_no_temporary", (t) => {
  const directory = scratch();
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "phases.json");
  const first = writeLaunchPhaseHandover({
    path,
    startedAtMs: 1_000,
    records: [{ phase: "launcher_start", elapsedMs: 0, atMs: 1_000 }],
  });
  assert.deepEqual(readLaunchPhaseHandover(path), first, "the document the writer returned is the one the reader gets");
  assert.deepEqual(
    readdirSync(directory),
    ["phases.json"],
    "the temporary file is removed on the way out, whether the rename landed or the write fell back to the destination",
  );
});

test("a_second_handover_replaces_the_first_whole", (t) => {
  const directory = scratch();
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "phases.json");
  writeLaunchPhaseHandover({
    path,
    startedAtMs: 1_000,
    records: [{ phase: "launcher_start", elapsedMs: 0, atMs: 1_000 }],
  });
  const second = writeLaunchPhaseHandover({
    path,
    startedAtMs: 2_000,
    records: [{ phase: "game_launched", elapsedMs: 5, atMs: 2_005 }],
  });
  assert.deepEqual(
    readLaunchPhaseHandover(path),
    second,
    "the reader sees the second document, not a merge of the two",
  );
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")).records, second.records, "one document, whole");
});

test("a phase clock stamps elapsed time on one clock and emits the one line spelling", () => {
  const emitted = [];
  const log = createLaunchPhaseLog({ startedAtMs: 1_000, emit: (line) => emitted.push(line) });
  const first = log.mark("launcher_start", 1_000);
  const second = log.mark("game_launched", 1_250);
  assert.deepEqual(first, { phase: "launcher_start", elapsedMs: 0, atMs: 1_000 });
  assert.deepEqual(second, { phase: "game_launched", elapsedMs: 250, atMs: 1_250 });
  assert.deepEqual(emitted, [
    'LAUNCH_PHASE {"phase":"launcher_start","elapsedMs":0,"atMs":1000}\n',
    'LAUNCH_PHASE {"phase":"game_launched","elapsedMs":250,"atMs":1250}\n',
  ]);
  assert.deepEqual(log.records, [first, second]);
  assert.equal(Object.isFrozen(first), true);
  assert.equal(Object.isFrozen(log), true);
  assert.equal(Object.isFrozen(log.records), true);
  assert.throws(() => log.records.push({}), TypeError, "the records getter exposes a frozen snapshot");
});

test("a phase clock refuses invalid clocks, moments before its start, and phases that go backwards", () => {
  for (const startedAtMs of [0, -1, 1.5, "1000", undefined]) {
    assert.throws(() => createLaunchPhaseLog({ startedAtMs, emit() {} }), /invalid_launch_phase_clock:/);
  }
  const emitted = [];
  const log = createLaunchPhaseLog({ startedAtMs: 1_000, emit: (line) => emitted.push(line) });
  assert.throws(() => log.mark("early", 999), /launch_phase_before_the_clock:early:1ms/);
  assert.throws(() => log.mark("fractional", 1_000.5), /invalid_launch_phase_moment:fractional:1000\.5/);
  assert.throws(() => log.mark("", 1_000), /invalid_launch_phase_record:phase_not_named/);
  assert.throws(() => log.mark(42, 1_000), /invalid_launch_phase_record:phase_not_named/);
  log.mark("later", 1_100);
  assert.throws(() => log.mark("earlier", 1_050), /launch_phase_went_backwards:earlier:50ms/);
  assert.deepEqual(
    log.records.map((record) => record.phase),
    ["later"],
  );
  assert.equal(emitted.length, 1, "a refused phase is neither recorded nor printed");
});

test("a phase clock adopts another process's records in order and refuses malformed ones", () => {
  const emitted = [];
  const log = createLaunchPhaseLog({ startedAtMs: 1_000, emit: (line) => emitted.push(line) });
  const count = log.adopt([
    { phase: "runner_process_start", elapsedMs: 400, atMs: 1_400 },
    { phase: "model_mounted", elapsedMs: 900, atMs: 1_900 },
  ]);
  assert.equal(count, 2);
  assert.deepEqual(
    log.records.map((record) => [record.phase, record.elapsedMs]),
    [
      ["runner_process_start", 400],
      ["model_mounted", 900],
    ],
  );
  assert.equal(emitted.length, 2);

  assert.throws(
    () => log.adopt([{ phase: "bad_duration", elapsedMs: -1, atMs: 1_900 }]),
    /invalid_launch_phase_record:elapsed_not_a_duration:bad_duration/,
  );
  assert.throws(
    () => log.adopt([{ phase: "bad_clock", elapsedMs: 900, atMs: 0 }]),
    /invalid_launch_phase_record:atMs_not_a_clock:bad_clock/,
  );
  assert.throws(
    () => log.adopt([{ phase: "backwards", elapsedMs: 100, atMs: 1_100 }]),
    /launch_phase_went_backwards:backwards:800ms/,
  );
  assert.deepEqual(
    log.records.map((record) => record.phase),
    ["runner_process_start", "model_mounted"],
  );
});

test("a handover refuses malformed paths, clocks and records by name before writing", (t) => {
  const directory = scratch();
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "phases.json");
  for (const bad of ["", null, 42]) {
    assert.throws(
      () => writeLaunchPhaseHandover({ path: bad, startedAtMs: 1_000, records: [] }),
      /invalid_launch_phase_handover_path/,
    );
  }
  for (const startedAtMs of [0, -5, 1.5]) {
    assert.throws(() => writeLaunchPhaseHandover({ path, startedAtMs, records: [] }), /invalid_launch_phase_clock:/);
  }
  assert.throws(
    () =>
      writeLaunchPhaseHandover({
        path,
        startedAtMs: 1_000,
        records: [{ phase: "bad", elapsedMs: -1, atMs: 1_000 }],
      }),
    /invalid_launch_phase_record:elapsed_not_a_duration:bad/,
  );
  assert.equal(existsSync(path), false, "a refused record leaves no document behind");
});

test("a handover reader returns null for no path and names unreadable or foreign documents", (t) => {
  const directory = scratch();
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  assert.equal(readLaunchPhaseHandover(""), null);
  assert.equal(readLaunchPhaseHandover(undefined), null);

  const missing = join(directory, "missing.json");
  assert.throws(() => readLaunchPhaseHandover(missing), /invalid_launch_phase_handover:unreadable:/);

  const path = join(directory, "phases.json");
  const writeDocument = (document) => writeFileSync(path, JSON.stringify(document), "utf8");
  writeFileSync(path, "{not json", "utf8");
  assert.throws(() => readLaunchPhaseHandover(path), /invalid_launch_phase_handover:unreadable:/);

  writeDocument({ startedAtMs: 0, records: [] });
  assert.throws(() => readLaunchPhaseHandover(path), /invalid_launch_phase_handover:clock/);

  writeDocument({ startedAtMs: 1_000, records: "not-an-array" });
  assert.throws(() => readLaunchPhaseHandover(path), /invalid_launch_phase_handover:records/);

  writeDocument({ startedAtMs: 1_000, records: [{ phase: "bad", elapsedMs: 0, atMs: 0 }] });
  assert.throws(() => readLaunchPhaseHandover(path), /invalid_launch_phase_handover:atMs_not_a_clock:bad/);

  writeDocument({ startedAtMs: 1_000, records: [{ phase: "", elapsedMs: 0, atMs: 1_000 }] });
  assert.throws(() => readLaunchPhaseHandover(path), /invalid_launch_phase_handover:phase_not_named/);
});
