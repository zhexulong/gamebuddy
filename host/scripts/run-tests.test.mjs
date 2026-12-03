import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import test from "node:test";
import {
  BATCH_FAILURE_KINDS,
  FAILURE_DETAIL_FILES_PER_BATCH,
  FAILURE_DETAIL_LINE_BUDGET,
  batchFailureKind,
  chunkTestFiles,
  discoverTestFiles,
  exclusiveGroupsFor,
  firstFailingTest,
  isEnvironmentalFailure,
  machineDefaultConcurrency,
  outputSilenceThresholdMs,
  preflightTestArtifact,
  readTestSummary,
  runCompiledTests,
  runDiscoveredTests,
  runTestBatches,
  ungroupedPlayerHostLifecycleFiles,
} from "./run-tests.mjs";
import { assertTestArtifactFreshness, assertTestArtifactInventory, writeTestArtifactInventory } from "./test-artifact-inventory.mjs";
import { runBoundedChild } from "./child-process-tool.mjs";

// A real file path, under the Host root, shaped like the ones `discoverTestFiles` hands the
// runner - so the message under test carries the same `dist-test/...` spelling production does.
// (These two cases used to pass a bare "slow.test.js", which the runner could only render as
// `..\slow.test.js`; the assertion then failed on a fixture that no real run produces.)
const staleFile = fileURLToPath(new URL("../dist-test/slow.test.js", import.meta.url));
const brokenFile = fileURLToPath(new URL("../dist-test/broken.test.js", import.meta.url));

async function withFixture(run) {
  const root = await mkdtemp(join(tmpdir(), "gamebuddy-test-runner-"));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/**
 * A fixture artifact with a fixture source tree, because the inventory now describes both: the
 * test files it emitted and the sources it was built from. A fixed build stamp is used
 * throughout so no assertion depends on how fast this machine writes files.
 */
const BUILD_STARTED_AT_MS = 1_800_000_000_000;

async function withArtifactFixture(run) {
  const root = await mkdtemp(join(tmpdir(), "gamebuddy-test-artifact-"));
  try {
    const sourceRoot = join(root, "src");
    const outputRoot = join(root, "dist-test");
    await mkdir(join(sourceRoot, "tavern"), { recursive: true });
    await mkdir(join(outputRoot, "tavern"), { recursive: true });
    await run({ root, sourceRoot, outputRoot });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** A source file with an explicit write time; the stamp is compared against it. */
async function writeSource(path, mtimeMs) {
  await writeFile(path, "");
  await utimes(path, new Date(mtimeMs), new Date(mtimeMs));
}

test("recursively discovers sorted nested regular test files and passes every path explicitly to Node", async () => withFixture(async (root) => {
  await mkdir(join(root, "z", "nested"), { recursive: true });
  await mkdir(join(root, "a"), { recursive: true });
  await writeFile(join(root, "z", "nested", "second.test.js"), "");
  await writeFile(join(root, "a", "first.test.js"), "");
  await writeFile(join(root, "a", "not-a-test.js"), "");

  const tests = await discoverTestFiles(root);
  assert.deepEqual(tests, [resolve(root, "a", "first.test.js"), resolve(root, "z", "nested", "second.test.js")]);
  const calls = [];
  await runDiscoveredTests(tests, { node: "node-under-test", runChild: async (options) => { calls.push(options); } });
  assert.deepEqual(calls, [{ command: "node-under-test", args: ["--import", pathToFileURL(resolve(import.meta.dirname, "compiled-test-bootstrap.mjs")).href, "--test", "--test-concurrency=1", ...tests], cwd: resolve(import.meta.dirname, "..") }]);
  // The silence reading depends on both callbacks reaching the supervisor: an `onOutput` that stopped here would
  // leave the runner with only the heartbeat, which is the clock this unit exists to stop trusting.
  const forwarded = [];
  await runDiscoveredTests(tests, {
    node: "node-under-test",
    runChild: async (options) => { forwarded.push([typeof options.onHeartbeat, typeof options.onOutput]); },
    onHeartbeat: () => {},
    onOutput: () => {},
  });
  assert.deepEqual(forwarded, [["function", "function"]]);
}));

test("discovers script-level ESM tests when explicitly requested", async () => withFixture(async (root) => {
  await writeFile(join(root, "script.test.mjs"), "");
  await writeFile(join(root, "compiled.test.js"), "");
  assert.deepEqual(await discoverTestFiles(root, ".test.mjs"), [resolve(root, "script.test.mjs")]);
}));

test("fails closed when the test root is missing, invalid, or contains no tests", async () => withFixture(async (root) => {
  await assert.rejects(discoverTestFiles(join(root, "missing")), /test_root_missing/);
  await writeFile(join(root, "not-a-directory"), "");
  await assert.rejects(discoverTestFiles(join(root, "not-a-directory")), /test_root_not_directory/);
  await assert.rejects(discoverTestFiles(root), /test_files_missing/);
}));

test("fails closed on symlinked test paths", async (t) => withFixture(async (root) => {
  const outside = join(root, "outside.test.js");
  await writeFile(outside, "");
  try {
    await symlink(outside, join(root, "linked.test.js"));
  } catch (error) {
    t.skip(`symlink unavailable: ${error.code}`);
    return;
  }
  await assert.rejects(discoverTestFiles(root), /test_path_symlink_or_reparse/);
}));

test("rejects an empty explicit test invocation", async () => {
  await assert.rejects(runDiscoveredTests([]), /test_files_missing/);
});

test("runs sorted test files in bounded fresh-coordinator batches with one suite deadline", async () => {
  const paths = ["a.test.js", "b.test.js", "c.test.js", "d.test.js", "e.test.js"];
  const calls = [];
  let clock = 0;
  await runTestBatches(paths, {
    suite: "fixture",
    batchSize: 2,
    timeoutMs: 1_000,
    now: () => clock,
    run: async (batch, options) => {
      calls.push({ batch, timeoutMs: options.timeoutMs });
      clock += 1;
    },
  });
  assert.deepEqual(calls, [
    { batch: ["a.test.js"], timeoutMs: 1_000 },
    { batch: ["b.test.js"], timeoutMs: 999 },
    { batch: ["c.test.js"], timeoutMs: 998 },
    { batch: ["d.test.js"], timeoutMs: 997 },
    { batch: ["e.test.js"], timeoutMs: 996 },
  ]);
  assert.deepEqual(chunkTestFiles(paths, 3), [["a.test.js", "b.test.js", "c.test.js"], ["d.test.js", "e.test.js"]]);
});

  test("uses a bounded 25-minute shared deadline when no suite timeout is supplied", async () => {
    const calls = [];
    await runTestBatches(["a.test.js"], {
      suite: "fixture",
      now: () => 0,
      run: async (batch, options) => {
        calls.push({ batch, timeoutMs: options.timeoutMs });
      },
    });
    // The suite deadline still bounds the run, but a file no longer receives it: a single
    // file gets its own (smaller) stall budget, because a file that never resolves must be named
    // and bounded instead of consuming the suite's remaining minutes in silence. It is sized for
    // a loaded machine (600s) - the point is to catch a hang, not to race a slow file.
    assert.deepEqual(calls, [{ batch: ["a.test.js"], timeoutMs: 600_000 }]);
  });

  test("names the file whose own budget expired, and keeps the suite deadline as its bound", async () => {
    const seen = [];
    await assert.rejects(
      runTestBatches([staleFile], {
        suite: "fixture",
        timeoutMs: 900_000,
        perFileMs: 5_000,
        now: () => 0,
        run: async (batch, options) => {
          seen.push({ batch, timeoutMs: options.timeoutMs });
          throw new Error("test_supervisor_timeout:pid=1:timeout_ms=5000");
        },
      }),
      /test_file_timeout:dist-test\/slow\.test\.js:budget_ms=5000/,
    );
    assert.deepEqual(seen, [{ batch: [staleFile], timeoutMs: 5_000 }]);

    // When the suite deadline is nearer than a file's own budget, the suite keeps owning the
    // failure - the per-file bound must not mask a suite that ran out of time.
    const nearDeadline = [];
    let clockMs = 0;
    await assert.rejects(
      runTestBatches(["first.test.js", "second.test.js"], {
        suite: "fixture",
        batchSize: 1,
        timeoutMs: 500,
        perFileMs: 900_000,
        now: () => clockMs,
        run: async (batch, options) => {
          nearDeadline.push({ batch, timeoutMs: options.timeoutMs });
          clockMs = 600;
        },
      }),
      /test_suite_timeout:fixture/,
    );
    assert.deepEqual(nearDeadline, [{ batch: ["first.test.js"], timeoutMs: 500 }]);
  });

  test("uses only a positive integer compiled per-file budget override", async () => {
    await assert.rejects(runCompiledTests({ perFileMs: 0 }), /invalid_test_file_timeout/);
    await assert.rejects(runCompiledTests({ perFileMs: 1.5 }), /invalid_test_file_timeout/);
    await assert.rejects(runTestBatches(["a.test.js"], { suite: "fixture", perFileMs: 99 }), /invalid_test_file_timeout/);
  });

  test("reports a killed child as a budget expiry and lets a real failure keep its own reason", async () => {
    // A child the supervisor killed is a budget expiry; a child that exited non-zero is its own
    // failure and must keep its message and output. Getting this backwards reports real failures
    // as timeouts and hides why they failed.
    await assert.rejects(
      runTestBatches([staleFile], {
        suite: "fixture",
        perFileMs: 5_000,
        now: () => 0,
        run: async () => {
          throw new Error("test_supervisor_timeout:pid=1:timeout_ms=5000\npartial output");
        },
      }),
      /test_file_timeout:dist-test\/slow\.test\.js:budget_ms=5000/,
    );

    await assert.rejects(
      runTestBatches([brokenFile], {
        suite: "fixture",
        perFileMs: 900_000,
        timeoutMs: 900_000,
        now: () => 0,
        run: async () => {
          throw new Error("test_runner_failed:code=1:signal=none\n✖ a test failed\nAssertionError: nope");
        },
      }),
      (error) => {
        assert.match(error.message, /test_runner_failed:code=1:signal=none/);
        assert.match(error.message, /AssertionError: nope/, "the child's own output must survive");
        assert.doesNotMatch(error.message, /test_file_timeout/);
        return true;
      },
    );
  });

/**
 * The distinction that existed nowhere: a child that is ALIVE and a child that is WORKING read identically, and the
 * only thing in the report that separated them was the age of the supervisor's own 30 s timer. Replayed at the shape
 * measured on 2026-11-12 - a lifecycle file's 17 tests all passed 43 ms into its life, the process then sat silent
 * and was killed at its 600 s budget while the timer kept ticking, so the failure said `silent_for_ms=31`.
 */
test("names a child that printed and then went quiet by its own last output, not by the supervisor's clock", async () => {
  const lines = [];
  const originalError = console.error;
  console.error = (line) => lines.push(line);
  let clock = 1_000;
  try {
    await assert.rejects(
      runTestBatches([staleFile], {
        suite: "fixture",
        perFileMs: 600_000,
        timeoutMs: 900_000,
        retryEnvironmental: false,
        now: () => clock,
        run: async (_batch, options) => {
          clock += 43;
          options.onOutput({ stream: "stdout" });
          clock += 29_957;
          options.onHeartbeat({ pid: 42, elapsedMs: 30_000 });
          clock += 569_000;
          throw new Error("test_supervisor_timeout:pid=42:timeout_ms=600000\n✔ 17 tests passed");
        },
      }),
      (error) => {
        // Both clocks, and neither presented as the other: the timer is 569 s old, the child's own last word
        // 598.957 s old. The old spelling gave only the first and called it "silent".
        assert.match(error.message, /budget_ms=600000:since_heartbeat_ms=569000:idle_ms=598957/u);
        assert.doesNotMatch(error.message, /silent_for_ms/u);
        return true;
      },
    );
  } finally {
    console.error = originalError;
  }
  assert.ok(
    lines.includes(
      "child_alive_after_output:dist-test/slow.test.js:kind=after_output:last_output_ms=43:idle_ms=598957:since_heartbeat_ms=569000",
    ),
    lines.join("\n"),
  );
});

/** A child that never printed at all is a wrong entry point or a failed spawn, not a leaked handle: named apart. */
test("names a child that never printed as no_output rather than as one that went quiet", async () => {
  const lines = [];
  const originalError = console.error;
  console.error = (line) => lines.push(line);
  let clock = 0;
  try {
    await assert.rejects(
      runTestBatches([staleFile], {
        suite: "fixture",
        perFileMs: 600_000,
        timeoutMs: 900_000,
        retryEnvironmental: false,
        now: () => clock,
        run: async (_batch) => {
          clock += 600_000;
          throw new Error("test_supervisor_timeout:pid=7:timeout_ms=600000\n");
        },
      }),
      /test_file_timeout/u,
    );
  } finally {
    console.error = originalError;
  }
  assert.ok(
    lines.includes(
      "child_alive_after_output:dist-test/slow.test.js:kind=no_output:last_output_ms=none:idle_ms=600000:since_heartbeat_ms=600000",
    ),
    lines.join("\n"),
  );
});

/**
 * One failing test exactly as Node's spec reporter wrote it in the 2026-11-12 run - the ✔/✖ lines as they
 * happened, then the diagnosis in a `✖ failing tests:` section at the END. The batch's own line shows the first
 * 600 characters of a child's output, which is the part before the section: that run reported 21 failing
 * batches with a file name, a test name and an exit code, and no assertion, no expected/actual and no location.
 *
 * The paths are built here rather than pasted, so the fixture carries no machine's absolute path.
 */
const reportedFile = resolve(import.meta.dirname, "../dist-test/player-preference.test.js");
const reportedOutput = [
  "✔ a stale expectedRevision is rejected across BOTH settings surfaces (604.1712ms)",
  "ℹ tests 2",
  "ℹ fail 1",
  "",
  "✖ failing tests:",
  "",
  "test at dist-test\\player-preference.test.js:183:1",
  "✖ both settings surfaces read and write ONE record under ONE revision (52.3892ms)",
  "  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:",
  "  + actual - expected",
  "  ",
  "    {",
  "      revision: 0,",
  "  -   paced: false,",
  "    }",
  "  ",
  `      at ${pathToFileURL(reportedFile).href}:192:16`,
  "      at process.processTicksAndRejections (node:internal/process/task_queues:104:5)",
  `      at async TestContext.<anonymous> (${pathToFileURL(resolve(import.meta.dirname, "../dist-test/other.test.js")).href}:184:5) {`,
  "    generatedMessage: true,",
  "    code: 'ERR_ASSERTION',",
  "    actual: { revision: 0 },",
  "    expected: { revision: 0, paced: false },",
  "    operator: 'deepStrictEqual',",
  "    diff: 'simple'",
  "  }",
].join("\n");

/** The expected/actual/operator block of a report carrying a forty-line diff, for the line budget. */
const wideDiffReport = reportedOutput.replace(
  "  -   paced: false,",
  Array.from({ length: 40 }, (_, index) => `  ${index % 2 === 0 ? "+" : "-"}   row${index}: ${index},`).join("\n"),
);

test("reads the failing assertion out of the child's own report", () => {
  const detail = firstFailingTest(reportedOutput);
  assert.ok(detail, "the section at the end of the report must be read");
  assert.equal(detail.name, "both settings surfaces read and write ONE record under ONE revision");
  assert.equal(detail.message, "AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:");
  assert.deepEqual(detail.properties, {
    expected: "{ revision: 0, paced: false }",
    actual: "{ revision: 0 }",
    operator: "'deepStrictEqual'",
  });
  // The first frame of the child's own code, not the second one and not a Node internal.
  assert.equal(detail.at, "dist-test/player-preference.test.js:192:16");
  assert.deepEqual(detail.diff, ["  -   paced: false,"]);
});

/** A test that threw rather than asserted has no expected/actual; its message and location still read. */
test("reads a test that threw rather than asserted", () => {
  const thrown = [
    "✖ failing tests:",
    "",
    "test at dist-test\\boom.test.js:8:1",
    "✖ plain throw (0.1337ms)",
    "  Error: boom from the product",
    `      at ${pathToFileURL(reportedFile).href}:9:9`,
    "      at Test.run (node:internal/test_runner/test:1402:25)",
  ].join("\n");
  const detail = firstFailingTest(thrown);
  assert.ok(detail, "a thrown error is still a failing test");
  assert.equal(detail.name, "plain throw");
  assert.equal(detail.message, "Error: boom from the product");
  assert.deepEqual(detail.properties, {});
  assert.deepEqual(detail.diff, []);
  assert.equal(detail.at, "dist-test/player-preference.test.js:9:9");
});

/** The three kinds, declared once: a child that never spoke is not a test that failed, and neither is silence
 * this runner merely failed to read. */
test("tells the three failure kinds apart", () => {
  assert.deepEqual(BATCH_FAILURE_KINDS, ["assertions", "no_output", "unparsed"]);
  assert.equal(batchFailureKind({ sawOutput: false }, undefined), "no_output");
  assert.equal(batchFailureKind({ sawOutput: true }, undefined), "unparsed");
  assert.equal(batchFailureKind({ sawOutput: true }, { name: "a test" }), "assertions");
  assert.equal(firstFailingTest(""), undefined);
  // A module error is a child that spoke and still failed, with no failing test to point at.
  assert.equal(firstFailingTest("Error [ERR_MODULE_NOT_FOUND]: Cannot find module 'x'\n"), undefined);
});

/**
 * The instrument every other diagnosis depends on: the batch names the failing test AND the assertion, so a
 * failing file does not have to be re-run by hand to find out what it asserted.
 */
test("prints the first failing assertion of a failing file, not only its name", async () => {
  const lines = [];
  const originalError = console.error;
  console.error = (line) => lines.push(line);
  try {
    await assert.rejects(
      runTestBatches([reportedFile], {
        suite: "fixture",
        timeoutMs: 10_000,
        retryEnvironmental: false,
        now: () => 0,
        run: async (_batch, options) => {
          options.onOutput({ stream: "stdout" });
          throw new Error(`test_runner_failed:code=1:signal=none\n${reportedOutput}`);
        },
      }),
      /test_runner_failed:code=1:signal=none/u,
    );
  } finally {
    console.error = originalError;
  }
  assert.ok(
    lines.includes(
      "host_test_suite_batch_failed:suite=fixture:batch=1/1:files=dist-test/player-preference.test.js:batch_failure_kind=assertions:keeping_going=true",
    ),
    lines.join("\n"),
  );
  assert.ok(
    lines.some((line) => line.startsWith("host_test_suite_batch_failure:file=dist-test/player-preference.test.js:kind=assertions\n")),
    lines.join("\n"),
  );
  const header = lines.findIndex((line) => line.startsWith("host_test_suite_failure_detail:"));
  assert.equal(
    lines[header],
    "host_test_suite_failure_detail:file=dist-test/player-preference.test.js:test=both settings surfaces read and write ONE record under ONE revision:message=AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:",
    lines.join("\n"),
  );
  assert.deepEqual(lines.slice(header + 1, header + 7), [
    "  expected: { revision: 0, paced: false }",
    "  actual: { revision: 0 }",
    "  operator: 'deepStrictEqual'",
    "  diff:",
    "  -   paced: false,",
    "  at: dist-test/player-preference.test.js:192:16",
  ]);
});

/** A batch whose child never spoke says `no_output`, which is the reading `child_alive_after_output` already
 * publishes for that child - and it prints no assertion detail, because there is none. */
test("names a silent child as no_output in the batch summary too", async () => {
  const lines = [];
  const originalError = console.error;
  console.error = (line) => lines.push(line);
  try {
    await assert.rejects(
      runTestBatches([staleFile], {
        suite: "fixture",
        timeoutMs: 10_000,
        retryEnvironmental: false,
        now: () => 0,
        run: async () => {
          throw new Error("test_runner_failed:code=1:signal=none\n");
        },
      }),
      /test_runner_failed:code=1:signal=none/u,
    );
  } finally {
    console.error = originalError;
  }
  assert.ok(
    lines.includes(
      "host_test_suite_batch_failed:suite=fixture:batch=1/1:files=dist-test/slow.test.js:batch_failure_kind=no_output:keeping_going=true",
    ),
    lines.join("\n"),
  );
  assert.ok(
    lines.some((line) => line.startsWith("host_test_suite_batch_failure:file=dist-test/slow.test.js:kind=no_output\n")),
    lines.join("\n"),
  );
  assert.deepEqual(
    lines.filter((line) => line.startsWith("host_test_suite_failure_detail:")),
    [],
    "a child that never spoke has no assertion to print",
  );
});

/** A child that spoke without failing a test is neither of those: it says so instead of being read as one. */
test("names a child that spoke without a failing test as unparsed", async () => {
  const lines = [];
  const originalError = console.error;
  console.error = (line) => lines.push(line);
  try {
    await assert.rejects(
      runTestBatches([brokenFile], {
        suite: "fixture",
        timeoutMs: 10_000,
        retryEnvironmental: false,
        now: () => 0,
        run: async (_batch, options) => {
          options.onOutput({ stream: "stderr" });
          throw new Error("test_runner_failed:code=1:signal=none\nError [ERR_MODULE_NOT_FOUND]: Cannot find module 'x'\n");
        },
      }),
      /test_runner_failed:code=1:signal=none/u,
    );
  } finally {
    console.error = originalError;
  }
  assert.ok(
    lines.includes(
      "host_test_suite_batch_failed:suite=fixture:batch=1/1:files=dist-test/broken.test.js:batch_failure_kind=unparsed:keeping_going=true",
    ),
    lines.join("\n"),
  );
  assert.deepEqual(
    lines.filter((line) => line.startsWith("host_test_suite_failure_detail:")),
    [],
  );
});

/** A batch where every file failed must still fit on one screen: three details, the rest named by path. */
test("details at most three files of one batch and names the rest", async () => {
  const paths = ["a", "b", "c", "d", "e"].map((name) => resolve(import.meta.dirname, `../dist-test/${name}.test.js`));
  const lines = [];
  const originalError = console.error;
  console.error = (line) => lines.push(line);
  try {
    await assert.rejects(
      runTestBatches(paths, {
        suite: "fixture",
        batchSize: 5,
        timeoutMs: 10_000,
        retryEnvironmental: false,
        now: () => 0,
        run: async (_batch, options) => {
          options.onOutput({ stream: "stdout" });
          throw new Error(`test_runner_failed:code=1:signal=none\n${reportedOutput}`);
        },
      }),
      /test_suite_failed:5 file\(s\)/u,
    );
  } finally {
    console.error = originalError;
  }
  const details = lines.filter((line) => line.startsWith("host_test_suite_failure_detail:"));
  assert.equal(details.length, FAILURE_DETAIL_FILES_PER_BATCH);
  assert.ok(
    lines.includes(
      "host_test_suite_failure_detail_omitted:suite=fixture:batch=1/1:files=dist-test/d.test.js,dist-test/e.test.js · and 2 more files in this batch, run them individually for detail",
    ),
    lines.join("\n"),
  );
});

/** The block is bounded, and the bound does not cost the location: a forty-line diff is cut, the frame is kept. */
test("bounds a detail block to its line budget", async () => {
  const lines = [];
  const originalError = console.error;
  console.error = (line) => lines.push(line);
  try {
    await assert.rejects(
      runTestBatches([reportedFile], {
        suite: "fixture",
        timeoutMs: 10_000,
        retryEnvironmental: false,
        now: () => 0,
        run: async (_batch, options) => {
          options.onOutput({ stream: "stdout" });
          throw new Error(`test_runner_failed:code=1:signal=none\n${wideDiffReport}`);
        },
      }),
      /test_runner_failed/u,
    );
  } finally {
    console.error = originalError;
  }
  const start = lines.findIndex((line) => line.startsWith("host_test_suite_failure_detail:"));
  assert.ok(start >= 0, lines.join("\n"));
  const end = lines.findIndex((line, index) => index > start && !line.startsWith("  "));
  const block = lines.slice(start, end < 0 ? undefined : end);
  assert.ok(block.length <= FAILURE_DETAIL_LINE_BUDGET, block.join("\n"));
  assert.ok(block.some((line) => line.startsWith("  at: ")), "the location survives the bound");
  assert.ok(block.some((line) => line.startsWith("  +") || line.startsWith("  -")), "the diff survives the bound");
  assert.ok(!block.includes("  +   row38: 38,"), "the tail of a long diff is cut");
});

/**
 * The threshold is derived from what this run has seen and published beside the gap that produced it, so a leak is
 * named inside the first couple of minutes instead of at the budget, and the number stays revisable.
 */
test("names a silent live child before its budget ends, on a threshold derived from observed gaps", async () => {
  // The floor is the poll interval times a margin, because silence shorter than the gap between two heartbeats
  // cannot be observed at all; a completed file that was quietly busy for longer raises it.
  assert.equal(outputSilenceThresholdMs(0), 120_000);
  assert.equal(outputSilenceThresholdMs(45_000), 180_000);

  const lines = [];
  const originalError = console.error;
  console.error = (line) => lines.push(line);
  let clock = 0;
  try {
    await runTestBatches(["quiet.test.js"], {
      suite: "fixture",
      now: () => clock,
      run: async (_batch, options) => {
        clock += 43;
        options.onOutput({ stream: "stdout" });
        clock += 119_957;
        options.onHeartbeat({ pid: 9, elapsedMs: 30_000 });
        clock += 1_000;
        options.onHeartbeat({ pid: 9, elapsedMs: 30_000 });
        clock += 1_000;
        options.onHeartbeat({ pid: 9, elapsedMs: 30_000 });
      },
    });
  } finally {
    console.error = originalError;
  }
  // 119.957 s of silence is under the threshold and says nothing; 120.957 s is over it and names the file once -
  // the third heartbeat is silent because the leak has already been reported for this child.
  assert.deepEqual(
    lines.filter((line) => line.startsWith("child_alive_after_output:")),
    ["child_alive_after_output:quiet.test.js:kind=after_output:last_output_ms=43:idle_ms=120957:since_heartbeat_ms=1000"],
  );
  assert.ok(
    lines.includes(
      "host_test_suite_population:suite=fixture · batches examined 1 of 1 · failed 0 · files 1 · wall_ms 122000 · max_silent_gap_ms 121957 · output_silence_threshold_ms 487828",
    ),
    lines.join("\n"),
  );
});

  test("keeps the files that contend on one machine-global build out of concurrent execution", async () => {
    // The four Stardew wire-parity files each spawn a real `dotnet test` against one shared
    // csproj; four simultaneous cold builds kill three of them. They must never overlap, while
    // everything else in the same batch still does.
    const members = [
      "dist-test/stardew-execution-request-wire-parity.test.js",
      "dist-test/stardew-snapshot-wire-parity.test.js",
    ];
    for (const member of members)
      assert.equal(exclusiveGroupsFor(member).length, 1, `${member} must be declared exclusive`);
    assert.equal(exclusiveGroupsFor("dist-test/runtime.test.js").length, 0, "an ordinary file stays concurrent");
    assert.equal(exclusiveGroupsFor("dist-test/tavern\\chat-lifecycle\\chat-lifecycle.test.js").length, 0);

    // The named-pipe coordinator is exclusive for a different reason: it is fine alone (2s here,
    // and passing alone on the CI runner) but depends on real syscall round trips, so a loaded
    // machine turns it into a stall-budget expiry. An exclusive file runs after the concurrent
    // pool has drained, which is the property the test below asserts.
    assert.equal(
      exclusiveGroupsFor("dist-test/gameplay-task-subagent.test.js").length,
      1,
      "the named-pipe coordinator must be declared exclusive",
    );
    // The same file once it declares the internals it pins. The group serializes a seam, so the declaration suffix is
    // not a reason to drop out of it - and the runner refuses to start when a declared group matches no file, so the
    // name the file actually has is the name the pattern has to reach.
    assert.equal(
      exclusiveGroupsFor("dist-test/gameplay-task-subagent.private.test.js").length,
      1,
      "the named-pipe coordinator must stay exclusive after it declares the internals it pins",
    );

    // And the Player Host lifecycle file, for the same reason measured again on 2026-10-26: 117 tests pass alone in
    // 34.5 s, while in a two-file batch it reported 21 and then went silent for 27 minutes - `silent_for_ms` showed
    // silence rather than work, so the fix is grouping and not a larger budget.
    assert.equal(
      exclusiveGroupsFor("dist-test/stardew-production-lifecycle-coordinator.internal.test.js").length,
      1,
      "the Player Host lifecycle file must be declared exclusive",
    );
    // That measurement belongs to the seam, not to one file name: every group the file was split into drives the same
    // real Player Host over the same named-pipe bridge, so each must be grouped too - and a file that names the family
    // while matching no group must be refused (`ungrouped_heavy_suite`) rather than quietly rejoin the pool that
    // produced the 27-minute silence.
    assert.equal(
      exclusiveGroupsFor("dist-test/stardew-production-lifecycle-coordinator-resume.internal.test.js").length,
      1,
      "a group the Player Host lifecycle file was split into must stay exclusive",
    );
    assert.deepEqual(ungroupedPlayerHostLifecycleFiles(["dist-test/stardew-production-lifecycle-coordinator.test.js"]), [
      "dist-test/stardew-production-lifecycle-coordinator.test.js",
    ]);
    assert.deepEqual(
      ungroupedPlayerHostLifecycleFiles([
        "dist-test/stardew-production-lifecycle-coordinator-resume.internal.test.js",
        "dist-test/runtime.test.js",
      ]),
      [],
      "a grouped family member and an ordinary file are both left alone",
    );

    let inFlight = 0;
    let mostConcurrent = 0;
    const exclusiveOverlap = [];
    const exclusiveOverlappedOrdinary = [];
    const exclusiveRunning = new Set();
    await runTestBatches(
      [
        "dist-test/ordinary-a.test.js",
        "dist-test/stardew-execution-request-wire-parity.test.js",
        "dist-test/ordinary-b.test.js",
        "dist-test/gameplay-task-subagent.test.js",
      ],
      {
        suite: "fixture",
        batchSize: 4,
        perFileMs: 900_000,
        timeoutMs: 900_000,
        run: async ([path]) => {
          const exclusive = exclusiveGroupsFor(path).length > 0;
          inFlight += 1;
          mostConcurrent = Math.max(mostConcurrent, inFlight);
          if (exclusive) {
            // Two members must never overlap, and an exclusive file must not overlap an ORDINARY
            // one either: that is what running after the pool drained means.
            if (exclusiveRunning.size > 0) exclusiveOverlap.push(path);
            if (inFlight > 1) exclusiveOverlappedOrdinary.push(path);
            exclusiveRunning.add(path);
          }
          await new Promise((resolve) => setTimeout(resolve, 5));
          if (exclusive) exclusiveRunning.delete(path);
          inFlight -= 1;
        },
      },
    );
    assert.deepEqual(exclusiveOverlap, [], "two members of one exclusive group must never overlap");
    assert.deepEqual(
      exclusiveOverlappedOrdinary,
      [],
      "an exclusive file runs after the concurrent pool has drained, never beside an ordinary file",
    );
    // The two ordinary files still overlapped each other: the exclusion is per file, not a
    // switch that serializes the whole suite.
    assert.equal(mostConcurrent, 2, "the ordinary files keep their concurrency");
  });

test("uses only a positive decimal compiled batch size override", async () => {
  await assert.rejects(runCompiledTests({ batchSize: 0 }), /invalid_test_batch_size/);
  await assert.rejects(runCompiledTests({ batchSize: 1.5 }), /invalid_test_batch_size/);
  await assert.rejects(runCompiledTests({ batchSize: Number.MAX_SAFE_INTEGER + 1 }), /invalid_test_batch_size/);
});

test("fails closed before starting a batch after the shared suite deadline", async () => {
  let clock = 0;
  const calls = [];
  await assert.rejects(
    runTestBatches(["a.test.js", "b.test.js"], {
      suite: "fixture",
      batchSize: 1,
      timeoutMs: 100,
      now: () => clock,
      run: async (batch) => {
        calls.push(batch);
        clock = 100;
      },
    }),
    /test_suite_timeout:fixture/,
  );
  assert.deepEqual(calls, [["a.test.js"]]);
  assert.throws(() => chunkTestFiles(["a.test.js"], 0), /invalid_test_batch_size/);
});


test("uses only a positive integer compiled concurrency override", async () => {
  await assert.rejects(runCompiledTests({ concurrency: 0 }), /invalid_test_concurrency/);
  await assert.rejects(runCompiledTests({ concurrency: 1.5 }), /invalid_test_concurrency/);
  await assert.rejects(runCompiledTests({ concurrency: Number.MAX_SAFE_INTEGER + 1 }), /invalid_test_concurrency/);
  await assert.rejects(runTestBatches(["a.test.js"], { suite: "fixture", concurrency: 0 }), /invalid_test_concurrency/);
});

test("keeps the batch-start line and per-file heartbeat CI parses", async () => {
  const hostRoot = resolve(import.meta.dirname, "..");
  const lines = [];
  const originalError = console.error;
  console.error = (line) => lines.push(line);
  try {
    await runTestBatches([join(hostRoot, "a.test.js")], {
      suite: "fixture",
      timeoutMs: 1_000,
      now: () => 0,
      run: async (batch, options) => {
        options.onHeartbeat({ pid: 42, elapsedMs: 7 });
      },
    });
  } finally {
    console.error = originalError;
  }
  assert.deepEqual(lines, [
    "host_test_suite_batch_start:suite=fixture:batch=1/1:files=1:paths=a.test.js:remaining_ms=1000",
    "host_test_suite_heartbeat:suite=fixture:batch=1/1:file=a.test.js:pid=42:elapsed_ms=7",
    // The population line belongs to this contract for the same reason: CI parses these lines, and a run
    // that never printed how much it examined is the reading this suite could not produce before.
    "host_test_suite_population:suite=fixture · batches examined 1 of 1 · failed 0 · files 1 · wall_ms 0 · max_silent_gap_ms 0 · output_silence_threshold_ms 120000",
    // ... and the totals line, which is how many TESTS ran and failed. This fixture's child returns no text at all, so
    // the batch says it read no summary rather than printing `tests 0` as if the file had held no tests.
    "host_test_suite_totals:files 0 · tests 0 · pass 0 · fail 0 · skipped 0 · batches_without_a_summary: 1 · files_without_a_summary: 1",
  ]);
});

async function nextTurn() {
  await new Promise((resolve) => setImmediate(resolve));
}

test("bounds a batch's concurrent file children and still runs every file", async () => {
  const paths = ["a", "b", "c", "d", "e", "f"].map((name) => `${name}.test.js`);
  const releases = [];
  const started = [];
  let inFlight = 0;
  let peak = 0;
  const suite = runTestBatches(paths, {
    suite: "fixture",
    batchSize: 6,
    concurrency: 2,
    timeoutMs: 60_000,
    run: async (batch) => {
      started.push(batch[0]);
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => releases.push(resolve));
      inFlight -= 1;
    },
  });
  await nextTurn();
  assert.deepEqual(started, ["a.test.js", "b.test.js"]);
  assert.equal(peak, 2);
  while (releases.length > 0) {
    releases.shift()();
    await nextTurn();
  }
  await suite;
  assert.equal(peak, 2);
  assert.deepEqual(started, paths);
});

  test("derives the default concurrency from the machine's own capacity", () => {
    // The default is the machine's report under a ceiling, and every step of it was measured: two
    // children ran the 161-file Game/Stardew subset in 185s, twelve in 95s, sixteen in 87s. A process
    // restricted to one effective CPU must never be handed a second child, because the extra
    // parallelism surfaces as a stall-budget expiry or a loopback reset on a file that is fine.
    assert.equal(machineDefaultConcurrency(1), 1, "one effective CPU gets one child");
    assert.equal(machineDefaultConcurrency(0), 1, "a machine reporting nothing still gets one child");
    assert.equal(machineDefaultConcurrency(2), 2, "a two-CPU box keeps the two children it always had");
    assert.equal(machineDefaultConcurrency(8), 6);
    assert.equal(machineDefaultConcurrency(32), 16, "a wide machine is no longer pinned to two children");
    assert.equal(machineDefaultConcurrency(64), 16, "the ceiling still holds, so a huge box is not spawn churn");
    assert.ok(
      machineDefaultConcurrency(32) > machineDefaultConcurrency(8),
      "concurrency must follow the machine's report, which is what a constant ceiling of two stopped it doing",
    );
  });

  test("defaults to the machine-derived concurrency within a batch", async () => {
  const paths = ["a", "b", "c", "d", "e"].map((name) => `${name}.test.js`);
  const releases = [];
  let inFlight = 0;
  let peak = 0;
  // The machine-derived default is a ceiling on how many children may overlap, so a batch with
  // fewer files than that reaches the file count instead of the ceiling.
  const expected = Math.min(paths.length, machineDefaultConcurrency());
  const suite = runTestBatches(paths, {
    suite: "fixture",
    batchSize: 5,
    timeoutMs: 60_000,
    run: async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => releases.push(resolve));
      inFlight -= 1;
    },
  });
    await nextTurn();
    assert.equal(peak, expected);
    while (releases.length > 0) {
      releases.shift()();
      await nextTurn();
    }
    await suite;
    assert.equal(peak, expected);
  });

test("a failed file fails the run and still awaits its in-flight siblings", async () => {
  // `--fail-fast` keeps the original property: the batch ends at its first failing file, "c" and "d"
  // never start, and nothing reports success while a child is still alive.
  const failFast = await runBatchWithFailingFirstFile({ keepGoing: false });
  await assert.rejects(failFast.suite, /fixture_child_failed/);
  assert.deepEqual(failFast.finished, ["b.test.js"]);

  // The default reaches the files the fail-fast run never started - a suite that stopped early used to
  // report that truncation as its result.
  const all = await runBatchWithFailingFirstFile({ keepGoing: true });
  await assert.rejects(all.suite, /fixture_child_failed/);
  assert.deepEqual([...all.finished].sort(), ["b.test.js", "c.test.js", "d.test.js"]);
});

/** One batch of four files whose first child fails; `b` blocks until the caller releases it. */
async function runBatchWithFailingFirstFile({ keepGoing }) {
  const paths = ["a", "b", "c", "d"].map((name) => `${name}.test.js`);
  const finished = [];
  let releaseSibling;
  const suite = runTestBatches(paths, {
    suite: "fixture",
    batchSize: 4,
    concurrency: 2,
    timeoutMs: 60_000,
    keepGoing,
    run: async (batch) => {
      if (batch[0] === "a.test.js") throw new Error("fixture_child_failed");
      if (batch[0] === "b.test.js") await new Promise((resolve) => { releaseSibling = resolve; });
      finished.push(batch[0]);
    },
  });
  await nextTurn();
  assert.equal(typeof releaseSibling, "function", "b must be in flight when a fails");
  releaseSibling();
  return { suite, finished };
}

test("fails closed at the shared suite deadline with concurrent file children", async () => {
  let clock = 0;
  const calls = [];
  await assert.rejects(
    runTestBatches(["a.test.js", "b.test.js", "c.test.js", "d.test.js"], {
      suite: "fixture",
      batchSize: 4,
      concurrency: 3,
      timeoutMs: 200,
      now: () => clock,
      run: async (batch, options) => {
        calls.push({ file: batch[0], timeoutMs: options.timeoutMs });
        clock += 100;
      },
    }),
    /test_suite_timeout:fixture/,
  );
  assert.deepEqual(calls, [
    { file: "a.test.js", timeoutMs: 200 },
    { file: "b.test.js", timeoutMs: 100 },
  ]);
});

test("records and verifies the artifact's own test-file inventory and source stamp", async () => withArtifactFixture(async ({ sourceRoot, outputRoot }) => {
  await writeSource(join(sourceRoot, "runtime.ts"), BUILD_STARTED_AT_MS - 20_000);
  await writeSource(join(sourceRoot, "tavern", "chat-pipeline-service.test.ts"), BUILD_STARTED_AT_MS - 10_000);
  await writeFile(join(outputRoot, "runtime.test.js"), "");
  await writeFile(join(outputRoot, "tavern", "chat.test.js"), "");
  await writeFile(join(outputRoot, "runtime.js"), "");

  const inventory = await writeTestArtifactInventory({ outputRoot, sourceRoot, buildStartedAtMs: BUILD_STARTED_AT_MS });
  assert.deepEqual(inventory, {
    schema: "gamebuddy-host-test-artifact-inventory/v2",
    buildStartedAtMs: BUILD_STARTED_AT_MS,
    sourceFileCount: 2,
    newestSourcePath: "tavern/chat-pipeline-service.test.ts",
    newestSourceMtimeMs: BUILD_STARTED_AT_MS - 10_000,
    testFileCount: 2,
    testFiles: ["runtime.test.js", "tavern/chat.test.js"],
  });
  assert.deepEqual(await assertTestArtifactInventory({ outputRoot }), { status: "complete", present: 2, expected: 2 });
  assert.deepEqual(await assertTestArtifactFreshness({ outputRoot, sourceRoot }), { status: "fresh", sourceFileCount: 2 });

  // An extra test file is not an incomplete artifact, and it does not make the sources look older.
  await writeFile(join(outputRoot, "extra.test.js"), "");
  assert.equal((await assertTestArtifactInventory({ outputRoot })).status, "complete");
  assert.equal((await assertTestArtifactFreshness({ outputRoot, sourceRoot })).status, "fresh");
}));

test("names a source newer than the artifact and the command that fixes it", async () => withArtifactFixture(async ({ sourceRoot, outputRoot }) => {
  await writeSource(join(sourceRoot, "runtime.ts"), BUILD_STARTED_AT_MS - 20_000);
  await writeSource(join(sourceRoot, "tavern", "chat-pipeline-service.test.ts"), BUILD_STARTED_AT_MS - 10_000);
  await writeFile(join(outputRoot, "runtime.test.js"), "");
  await writeTestArtifactInventory({ outputRoot, sourceRoot, buildStartedAtMs: BUILD_STARTED_AT_MS });

  // The fix lands after the artifact was built: the artifact is still complete, and now wrong.
  await writeSource(join(sourceRoot, "tavern", "chat-pipeline-service.test.ts"), BUILD_STARTED_AT_MS + 1_000);
  await assert.rejects(
    assertTestArtifactFreshness({ outputRoot, sourceRoot }),
    /^Error: test_artifact_stale:newest_source=tavern\/chat-pipeline-service\.test\.ts:artifact_built=\d{4}-\d{2}-\d{2}T[\d:.]+Z:run=`pnpm build:test`$/,
  );

  // Rebuilding after that edit is what makes it true again.
  await writeTestArtifactInventory({ outputRoot, sourceRoot, buildStartedAtMs: BUILD_STARTED_AT_MS + 2_000 });
  assert.deepEqual(await assertTestArtifactFreshness({ outputRoot, sourceRoot }), { status: "fresh", sourceFileCount: 2 });
}));

test("names a source tree that changed size even when no write is newer than the build", async () => withArtifactFixture(async ({ root, sourceRoot, outputRoot }) => {
  await writeSource(join(sourceRoot, "runtime.ts"), BUILD_STARTED_AT_MS - 20_000);
  await writeSource(join(sourceRoot, "tavern", "chat.test.ts"), BUILD_STARTED_AT_MS - 10_000);
  await writeFile(join(outputRoot, "runtime.test.js"), "");
  await writeTestArtifactInventory({ outputRoot, sourceRoot, buildStartedAtMs: BUILD_STARTED_AT_MS });

  // A source deleted after the build: no write time moved, but the artifact still runs the
  // compiled test of a file that no longer exists.
  await rm(join(sourceRoot, "runtime.ts"));
  await assert.rejects(
    assertTestArtifactFreshness({ outputRoot, sourceRoot }),
    /^Error: test_artifact_stale:source_files=2->1:artifact_built=\d{4}-\d{2}-\d{2}T[\d:.]+Z:run=`pnpm build:test`$/,
  );

  // A source added with an older write time than the build.
  await writeSource(join(sourceRoot, "runtime.ts"), BUILD_STARTED_AT_MS - 30_000);
  await writeSource(join(sourceRoot, "tavern", "another.test.ts"), BUILD_STARTED_AT_MS - 30_000);
  await assert.rejects(assertTestArtifactFreshness({ outputRoot, sourceRoot }), /test_artifact_stale:source_files=2->3:artifact_built=/);

  // The same holds for a source tree that is empty: that is a size change, not an error about
  // reading one.
  await mkdir(join(root, "empty-src"), { recursive: true });
  await assert.rejects(assertTestArtifactFreshness({ outputRoot, sourceRoot: join(root, "empty-src") }), /test_artifact_stale:source_files=2->0:/);
}));

test("fails a stale artifact at preflight, before it can produce a verdict", async () => withArtifactFixture(async ({ root, sourceRoot, outputRoot }) => {
  await writeSource(join(sourceRoot, "runtime.ts"), BUILD_STARTED_AT_MS - 20_000);
  await writeFile(join(outputRoot, "runtime.test.js"), "");
  await writeTestArtifactInventory({ outputRoot, sourceRoot, buildStartedAtMs: BUILD_STARTED_AT_MS });
  assert.deepEqual(await assertTestArtifactInventory({ outputRoot }), { status: "complete", present: 1, expected: 1 });

  await writeSource(join(sourceRoot, "runtime.ts"), BUILD_STARTED_AT_MS + 1_000);
  await assert.rejects(preflightTestArtifact({ root, outputRoot, sourceRoot }), /test_artifact_stale:newest_source=runtime\.ts:artifact_built=/);

  // Rebuilt, the same fixture no longer stops at the staleness gate: the preflight continues to
  // the verification manifest, which is the next gate and this fixture has none to read. That is
  // the ordering being asserted, not a passing preflight.
  await writeTestArtifactInventory({ outputRoot, sourceRoot, buildStartedAtMs: BUILD_STARTED_AT_MS + 2_000 });
  await assert.rejects(preflightTestArtifact({ root, outputRoot, sourceRoot }), /host_verification_artifact_manifest_missing/);
}));

test("degrades honestly when the artifact cannot say how old it is", async () => withArtifactFixture(async ({ sourceRoot, outputRoot }) => {
  await writeSource(join(sourceRoot, "runtime.ts"), BUILD_STARTED_AT_MS - 20_000);
  await writeFile(join(outputRoot, "runtime.test.js"), "");
  await writeFile(
    join(outputRoot, "test-artifact-inventory.json"),
    `${JSON.stringify({ schema: "gamebuddy-host-test-artifact-inventory/v1", testFileCount: 1, testFiles: ["runtime.test.js"] }, null, 2)}\n`,
  );

  // A v1 inventory is still a complete inventory; it simply cannot be compared against sources.
  assert.deepEqual(await assertTestArtifactInventory({ outputRoot }), { status: "complete", present: 1, expected: 1 });
  assert.deepEqual(await assertTestArtifactFreshness({ outputRoot, sourceRoot }), { status: "unrecorded" });
  // So is an artifact that carries no inventory at all.
  assert.deepEqual(await assertTestArtifactFreshness({ outputRoot: join(outputRoot, "absent"), sourceRoot }), { status: "unrecorded" });
}));

test("refuses to write an inventory that cannot say when the build froze its inputs", async () => withArtifactFixture(async ({ root, sourceRoot, outputRoot }) => {
  await writeSource(join(sourceRoot, "runtime.ts"), BUILD_STARTED_AT_MS - 20_000);
  await writeFile(join(outputRoot, "runtime.test.js"), "");

  // Refused rather than defaulted to "now": a publish-time stamp cannot see an edit made while
  // the compile was running, which is the edit the stamp exists to catch.
  await assert.rejects(writeTestArtifactInventory({ outputRoot, sourceRoot }), /test_artifact_inventory_build_time_invalid/);
  await assert.rejects(writeTestArtifactInventory({ outputRoot, sourceRoot, buildStartedAtMs: 0 }), /test_artifact_inventory_build_time_invalid/);
  await assert.rejects(writeTestArtifactInventory({ outputRoot, sourceRoot, buildStartedAtMs: 1.5 }), /test_artifact_inventory_build_time_invalid/);

  await mkdir(join(root, "empty-src"), { recursive: true });
  await assert.rejects(
    writeTestArtifactInventory({ outputRoot, sourceRoot: join(root, "empty-src"), buildStartedAtMs: BUILD_STARTED_AT_MS }),
    /test_artifact_source_tree_empty/,
  );
}));

test("names a shortfall as test_artifact_incomplete instead of running a partial tree", async () => withArtifactFixture(async ({ sourceRoot, outputRoot }) => {
  await writeSource(join(sourceRoot, "runtime.ts"), BUILD_STARTED_AT_MS - 20_000);
  await writeFile(join(outputRoot, "first.test.js"), "");
  await writeFile(join(outputRoot, "second.test.js"), "");
  await writeTestArtifactInventory({ outputRoot, sourceRoot, buildStartedAtMs: BUILD_STARTED_AT_MS });
  await rm(join(outputRoot, "second.test.js"));

  await assert.rejects(assertTestArtifactInventory({ outputRoot }), /test_artifact_incomplete:present=1:expected=2:missing=second\.test\.js/);
}));

test("degrades honestly when an artifact predates the inventory", async () => withFixture(async (root) => {
  await writeFile(join(root, "runtime.test.js"), "");
  assert.deepEqual(await assertTestArtifactInventory({ outputRoot: root }), { status: "absent" });
}));

/**
 * Every batch runs by default; `--fail-fast` is the interactive exception. Before this the default was
 * fail-fast, so the suite's exit code answered "did the first failing batch fail" and the batches it
 * never reached were named nowhere.
 */
test("every batch runs by default, and each failing file keeps its own reason", async () => {
  const paths = ["a.test.js", "b.test.js", "c.test.js"];
  const failFastCalls = [];
  await assert.rejects(
    runTestBatches(paths, {
      suite: "fixture",
      batchSize: 1,
      timeoutMs: 10_000,
      keepGoing: false,
      retryEnvironmental: false,
      run: async (batch) => {
        failFastCalls.push(batch[0]);
        if (batch[0] !== "b.test.js") throw new Error(`test_runner_failed:code=1:signal=none\nAssertionError: ${batch[0]}`);
      },
    }),
    (error) => {
      assert.match(error.message, /test_suite_failed:1 file\(s\): a\.test\.js/u);
      assert.match(error.message, /batches examined 1 of 3 · remaining 2 not run · batches_not_run 2/u);
      assert.match(error.message, /host_test_suite_batch_not_run:suite=fixture:batch=2\/3:reason=fail_fast/u);
      return true;
    },
  );
  assert.deepEqual(failFastCalls, ["a.test.js"], "fail-fast ends the run at the first failing batch");

  const keptCalls = [];
  await assert.rejects(
    runTestBatches(paths, {
      suite: "fixture",
      batchSize: 1,
      timeoutMs: 10_000,
      retryEnvironmental: false,
      run: async (batch) => {
        keptCalls.push(batch[0]);
        if (batch[0] !== "b.test.js") throw new Error(`test_runner_failed:code=1:signal=none\nAssertionError: ${batch[0]}`);
      },
    }),
    // The message spells each failing file relative to the host root, so a bare fixture name stays bare.
    /test_suite_failed:2 file\(s\): a\.test\.js, c\.test\.js/u,
  );
  assert.deepEqual(keptCalls, ["a.test.js", "b.test.js", "c.test.js"], "the default runs the later batches too");
});

test("an environmental failure is retried once, alone, and a second failure still fails", async () => {
  const calls = [];
  await runTestBatches(["flaky.test.js"], {
    suite: "fixture",
    batchSize: 1,
    timeoutMs: 10_000,
    run: async () => {
      calls.push(1);
      if (calls.length === 1)
        throw new Error("test_runner_failed:code=1:signal=none\n[cause]: Error: read ECONNRESET");
    },
  });
  assert.equal(calls.length, 2, "the retry runs the file a second time");

  const persistent = [];
  await assert.rejects(
    runTestBatches(["always-reset.test.js"], {
      suite: "fixture",
      batchSize: 1,
      timeoutMs: 10_000,
      run: async () => {
        persistent.push(1);
        throw new Error("test_runner_failed:code=1:signal=none\n[cause]: Error: read ECONNRESET");
      },
    }),
    /test_runner_failed/u,
  );
  assert.equal(persistent.length, 2, "exactly one retry, never a loop");
});

test("a child that asserted is never retried and never called environmental", async () => {
  const calls = [];
  await assert.rejects(
    runTestBatches(["asserted.test.js"], {
      suite: "fixture",
      batchSize: 1,
      timeoutMs: 10_000,
      run: async () => {
        calls.push(1);
        // The same transport cause in the same output, beside an assertion: the assertion wins.
        throw new Error(
          "test_runner_failed:code=1:signal=none\nAssertionError [ERR_ASSERTION]: expected 1\n[cause]: Error: read ECONNRESET",
        );
      },
    }),
    /AssertionError/u,
  );
  assert.equal(calls.length, 1, "an assertion failure is the code's, and is reported as it arrived");
  assert.equal(isEnvironmentalFailure(new Error("AssertionError: x\nECONNRESET")), false);
  assert.equal(isEnvironmentalFailure(new Error("test_runner_failed:code=1\n[cause]: read ECONNRESET")), true);
  // Two publisher fixtures contend on one lock file in a temp root: the loser reports EPERM in a
  // batch and passes alone, which is the same class as the socket reset.
  assert.equal(
    isEnvironmentalFailure(
      new Error("test_runner_failed:code=1:signal=none\nError: EPERM: operation not permitted, open 'x\\.test-publisher.lock'"),
    ),
    true,
  );
  // The runner's own budget kill is the machine's too: it is the relabel applied when the SUPERVISOR
  // killed a child for its budget, and a batch's budget is shortened by the suite deadline. The
  // two-sided rule still protects the code's failures - a kill whose captured output carries an
  // assertion is not retried.
  assert.equal(isEnvironmentalFailure(new Error("test_file_timeout:x.test.js:budget_ms=600000")), true);
  assert.equal(
    isEnvironmentalFailure(
      new Error("test_file_timeout:x.test.js:budget_ms=600000\n✖ drops the bound\nAssertionError: expected 1"),
    ),
    false,
  );
});
/**
 * The reading this suite could not produce before: an early failing batch ended the run, so the output
 * said "batch 1 failed" and nothing said batches 2 and 3 had not run. Both readings are asserted here -
 * fail-fast names the truncation, and the default reports the whole population with the later batches'
 * results still in it.
 */
test("an early failing batch does not hide the batches after it", async () => {
  const runFixture = async ({ keepGoing }) => {
    const calls = [];
    const lines = [];
    const originalError = console.error;
    console.error = (line) => lines.push(line);
    try {
      const rejection = await runTestBatches(["a.test.js", "b.test.js", "c.test.js"], {
        suite: "fixture",
        batchSize: 1,
        timeoutMs: 10_000,
        keepGoing,
        retryEnvironmental: false,
        now: () => 0,
        run: async (batch) => {
          calls.push(batch[0]);
          if (batch[0] === "a.test.js")
            throw new Error("test_runner_failed:code=1:signal=none\nAssertionError: injected early failure");
        },
      }).then(
        () => null,
        (error) => error,
      );
      return { calls, lines, rejection };
    } finally {
      console.error = originalError;
    }
  };

  // `--fail-fast`: one batch examined, and the two it never reached are named instead of vanishing.
  const failFast = await runFixture({ keepGoing: false });
  assert.ok(failFast.rejection, "a failing batch must not read as a passing suite");
  assert.deepEqual(failFast.calls, ["a.test.js"]);
  assert.ok(
    failFast.lines.includes(
      "host_test_suite_population:suite=fixture · batches examined 1 of 3 · remaining 2 not run · batches_not_run 2 · failed 1 · files 3 · wall_ms 0 · max_silent_gap_ms 0 · output_silence_threshold_ms 120000",
    ),
    failFast.lines.join("\n"),
  );

  // The default: every batch runs, the injected failure keeps its own message, and the later batches
  // still run after it.
  const all = await runFixture({ keepGoing: true });
  assert.deepEqual(all.calls, ["a.test.js", "b.test.js", "c.test.js"], "the later batches ran");
  assert.ok(
    all.lines.includes(
      "host_test_suite_population:suite=fixture · batches examined 3 of 3 · failed 1 · files 3 · wall_ms 0 · max_silent_gap_ms 0 · output_silence_threshold_ms 120000",
    ),
    all.lines.join("\n"),
  );
  assert.match(all.rejection.message, /test_suite_failed:1 file\(s\): a\.test\.js/u);
  assert.match(all.rejection.message, /injected early failure/u, "the failing file keeps its own reason");
  assert.match(
    all.rejection.message,
    /batches examined 3 of 3 · failed 1 · files 3/u,
    "the error carries the population, so the exit code and the message agree",
  );
});

/**
 * A batch the run never reached is published by name with the reason, and it is never a passing run:
 * `batches examined 39 of 40` with `batches_not_run 1` names batch 40 and exits non-zero. The injection
 * is a clock, because the suite deadline is the one cause in this runner that stops a batch from starting.
 */
test("a batch the run never reached is published by name and fails the run", async () => {
  const paths = Array.from({ length: 40 }, (_, index) => `batch-${index + 1}.test.js`);
  const lines = [];
  let clock = 0;
  const originalError = console.error;
  console.error = (line) => lines.push(line);
  let rejection;
  try {
    rejection = await runTestBatches(paths, {
      suite: "fixture",
      batchSize: 1,
      timeoutMs: 39_050,
      retryEnvironmental: false,
      now: () => clock,
      run: async () => {
        clock += 1_000;
      },
    }).then(
      () => null,
      (error) => error,
    );
  } finally {
    console.error = originalError;
  }
  assert.ok(rejection, "a batch that did not run must not read as a passing suite");
  assert.match(rejection.message, /test_suite_timeout:fixture/u);
  assert.match(rejection.message, /batches examined 39 of 40 · remaining 1 not run · batches_not_run 1/u);
  assert.match(
    rejection.message,
    /host_test_suite_batch_not_run:suite=fixture:batch=40\/40:reason=suite_deadline:files=1:paths=batch-40\.test\.js/u,
    "the batch that did not run is named with the files it would have run",
  );
  assert.ok(
    lines.includes(
      "host_test_suite_population:suite=fixture · batches examined 39 of 40 · remaining 1 not run · batches_not_run 1 · failed 0 · files 40 · wall_ms 39000 · max_silent_gap_ms 1000 · output_silence_threshold_ms 120000",
    ),
    lines.join("\n"),
  );
});

test("a suite with no files publishes a blocked population instead of a green one", async () => {
  const lines = [];
  const originalError = console.error;
  console.error = (line) => lines.push(line);
  try {
    await assert.rejects(runTestBatches([], { suite: "fixture" }), /test_files_missing/u);
  } finally {
    console.error = originalError;
  }
  assert.deepEqual(lines, [
    "host_test_suite_population:suite=fixture · batches examined 0 of 0 · failed 0 · files 0 · wall_ms 0 · zero_population_blocked",
  ]);
});

// ---------------------------------------------------------------------------------------------------------------
// The tests a run held, read from each child's own summary.
//
// MEASURED (the run this unit answers): `pnpm --dir host test` finished 452 files in 21m07s and published "18 failing
// files" - never a test count, because only 3 of its 46 batch summaries printed one. "18 files failed" cannot tell one
// failing assertion from four hundred, so the number every lane needed did not exist as a reading.
// ---------------------------------------------------------------------------------------------------------------

/** A child's own spec-reporter summary, in the shape Node 24 prints for one file. */
const summaryText = (tests, pass, fail, skipped = 0, todo = 0, cancelled = 0) =>
  [
    "✔ a test that passed (0.1ms)",
    `ℹ tests ${String(tests)}`,
    "ℹ suites 0",
    `ℹ pass ${String(pass)}`,
    `ℹ fail ${String(fail)}`,
    `ℹ cancelled ${String(cancelled)}`,
    `ℹ skipped ${String(skipped)}`,
    `ℹ todo ${String(todo)}`,
    "ℹ duration_ms 12.5",
  ].join("\n");

test("a child's own summary is the count, and it must close", () => {
  assert.deepEqual(readTestSummary(summaryText(9, 8, 1)), {
    tests: 9,
    pass: 8,
    fail: 1,
    skipped: 0,
    todo: 0,
    cancelled: 0,
  });
  // A summary whose parts do not add up is NOT read as a smaller number: it is a shape this parser does not know, and
  // the run has to say so rather than publish a total that quietly lost tests.
  assert.equal(readTestSummary("ℹ tests 9\nℹ pass 8\nℹ fail 0"), undefined, "three of six labels is not a summary");
  assert.equal(
    readTestSummary(["ℹ tests 9", "ℹ pass 4", "ℹ fail 4", "ℹ cancelled 0", "ℹ skipped 0", "ℹ todo 0"].join("\n")),
    undefined,
    "nine tests cannot be four passing and four failing",
  );
  assert.equal(readTestSummary(""), undefined);
  assert.equal(readTestSummary(undefined), undefined);
});

test("the totals line is the run's tests, and a file that printed none fails the run by name", async () => {
  const lines = [];
  const originalError = console.error;
  console.error = (line) => lines.push(line);
  let error;
  try {
    await runTestBatches(["green.test.js", "red.test.js"], {
      suite: "fixture",
      timeoutMs: 5_000,
      now: () => 0,
      run: async ([path]) => {
        if (path === "green.test.js") return { output: summaryText(7, 7, 0) };
        throw new Error(`test_runner_failed:code=1:signal=none\n${summaryText(3, 1, 2)}`);
      },
    }).catch((thrown) => {
      error = thrown;
    });
  } finally {
    console.error = originalError;
  }

  const totals = lines.find((line) => line.startsWith("host_test_suite_totals:"));
  assert.equal(
    totals,
    "host_test_suite_totals:files 2 · tests 10 · pass 8 · fail 2 · skipped 0 · batches_without_a_summary: 0",
    "ten tests ran across the two files and two of them failed - the reading that did not exist before",
  );
  assert.match(
    error.message,
    /test_suite_failed:1 file\(s\): red\.test\.js/u,
    "the failing file is still named with its own reason",
  );
  assert.ok(error.message.includes(totals), "the failure carries the total too: a red run is when someone needs it");

  // The other side: a file that PASSED and printed nothing readable is a hole in the total, not a file with no tests.
  const silent = [];
  console.error = (line) => silent.push(line);
  let silentError;
  try {
    await runTestBatches(["quiet.test.js"], {
      suite: "fixture",
      timeoutMs: 5_000,
      now: () => 0,
      run: async () => ({ output: "✔ a test that passed (0.1ms)\n" }),
    }).catch((thrown) => {
      silentError = thrown;
    });
  } finally {
    console.error = originalError;
  }
  assert.match(
    silentError.message,
    /test_suite_totals_incomplete:fixture:1 file\(s\) printed no readable test summary: quiet\.test\.js/u,
    "a passed file with no summary must not shrink the total silently",
  );
  assert.equal(silentError.reading.tests, 0, "and the reading says what it could not count");
});

test("the production seam hands the summary through: a real child's counts are read, not re-derived", async () => {
  // The gate has to be driven from the side that really runs a file, or a runner that stopped capturing the child's text
  // would look exactly like a suite whose tests were never counted. One tiny real child: 2 tests, one skipped.
  //
  // WHY THE CHILD'S ENVIRONMENT IS CLEANED. This test runs INSIDE `node --test`, which sets `NODE_TEST_CONTEXT` for the
  // file it is running; a grandchild that inherits it reports to the runner that spawned it instead of printing its own
  // summary, which is a fact about this test's own nesting and not about the runner. The production suite is not a test
  // child, so the sanitizing is the fixture's and is stated here rather than hidden in the runner.
  const childEnvironment = { ...process.env };
  for (const key of Object.keys(childEnvironment)) if (key.startsWith("NODE_TEST_CONTEXT")) delete childEnvironment[key];
  const root = await mkdtemp(join(tmpdir(), "gamebuddy-summary-seam-"));
  try {
    const file = join(root, "seam.test.mjs");
    await writeFile(
      file,
      [
        'import test from "node:test";',
        'test("passes", () => {});',
        'test("is skipped", { skip: "on purpose" }, () => {});',
      ].join("\n"),
    );
    const result = await runDiscoveredTests([file], {
      timeoutMs: 120_000,
      runChild: (options) => runBoundedChild({ ...options, spawnOptions: { env: childEnvironment } }),
    });
    assert.equal(typeof result.output, "string", "the supervisor returns the child's own text");
    assert.deepEqual(readTestSummary(result.output), {
      tests: 2,
      pass: 1,
      fail: 0,
      skipped: 1,
      todo: 0,
      cancelled: 0,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
