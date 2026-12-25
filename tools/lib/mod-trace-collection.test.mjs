import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { collectModTraces } from "./mod-trace-collection.mjs";

/**
 * A RUN SHOULD BE ABLE TO READ ITS OWN SPANS.
 *
 * Measured `multiplayer-loop-8767855b`: the report said `TIME game thread: not_measured (no Mod trace read)` while the
 * trace sat in the machine's ErrorLogs directory. These cases pin the population bound that keeps a sibling lane's client
 * out of our run.
 */

const staged = () => {
  const root = mkdtempSync(join(tmpdir(), "mod-traces-"));
  mkdirSync(join(root, "errorlogs"));
  mkdirSync(join(root, "trace"));
  return { root, errorLogs: join(root, "errorlogs"), destination: join(root, "trace") };
};

const traceAt = (dir, name, writtenAtMs) => {
  const path = join(dir, name);
  writeFileSync(path, '{"traceEvents":[]}\n');
  utimesSync(path, writtenAtMs / 1000, writtenAtMs / 1000);
  return path;
};

test("a trace written after the run started is copied into the run", () => {
  const { root, errorLogs, destination } = staged();
  try {
    traceAt(errorLogs, "gamebuddy-trace-20261207-054234.json", 2_000_000);
    const read = collectModTraces({ errorLogsDir: errorLogs, runStartedAtMs: 1_900_000, destinationDir: destination });
    assert.deepEqual([...read.copied], ["gamebuddy-trace-20261207-054234.json"]);
    assert.equal(read.examined, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a trace from before the launch is somebody else's client", () => {
  const { root, errorLogs, destination } = staged();
  try {
    traceAt(errorLogs, "gamebuddy-trace-20261206-120000.json", 1_000_000);
    traceAt(errorLogs, "gamebuddy-trace-20261207-054234.json", 2_000_000);
    const read = collectModTraces({ errorLogsDir: errorLogs, runStartedAtMs: 1_900_000, destinationDir: destination });
    assert.deepEqual([...read.copied], ["gamebuddy-trace-20261207-054234.json"]);
    assert.deepEqual([...read.skipped], ["gamebuddy-trace-20261206-120000.json"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("other files in the directory are not examined at all", () => {
  const { root, errorLogs, destination } = staged();
  try {
    writeFileSync(join(errorLogs, "SMAPI-latest.txt"), "log\n");
    const read = collectModTraces({ errorLogsDir: errorLogs, runStartedAtMs: 0, destinationDir: destination });
    assert.equal(read.examined, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a directory that is not there answers empty rather than throwing", () => {
  const read = collectModTraces({
    errorLogsDir: join(tmpdir(), "does-not-exist-mod-traces"),
    runStartedAtMs: 0,
    destinationDir: tmpdir(),
  });
  assert.equal(read.examined, 0);
  assert.equal(read.copied.length, 0);
});
