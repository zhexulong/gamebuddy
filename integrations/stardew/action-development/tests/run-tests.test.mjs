import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { listPackageTests, runPackageTests, SAFE_TEST_FILE } from "../src/run-tests.mjs";

test("lists only explicit package test modules, and names the ones that declare a prerequisite", async () => {
  const { tests, blocked } = await listPackageTests();
  assert.ok(tests.length > 0);
  assert.ok(tests.every((entry) => SAFE_TEST_FILE.test(entry.replace(/^tests\//, ""))));
  assert.ok(blocked.every((entry) => entry.reason.length > 20), "a blocked test must say why, not just that it was blocked");
  assert.ok(
    tests.length + blocked.length > 0,
    "a suite with no test file in either list is not a population",
  );
  /*
   * Nothing may disappear from both lists. The population is the directory, so a test that is in neither
   * list is a test that silently stopped being run - which is the failure this runner exists to prevent.
   */
  const onDisk = (await readdir(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "tests")))
    .filter((name) => name.endsWith(".test.mjs"))
    .map((name) => `tests/${name}`)
    .sort();
  assert.deepEqual([...tests, ...blocked.map((entry) => entry.entry)].sort(), onDisk);
});

test("a declared prerequisite blocks only when it is absent, and never silently", async () => {
  const absent = await listPackageTests({ environment: {} });
  const present = await listPackageTests({
    environment: { GAMEBUDDY_STARDEW_GAME_PATH: path.resolve("test-support", "a-game-folder") },
  });
  /* Without a readable Stardew Valley.dll the declaring test is blocked; the count cannot grow. */
  assert.ok(absent.blocked.length >= 1);
  assert.ok(absent.blocked.every((entry) => entry.reason.length > 20));
  /* A path that does not hold the assembly is not a satisfied prerequisite. */
  assert.equal(present.blocked.length, absent.blocked.length);
});

test("launches Node tests with explicit files and no shell", async () => {
  const calls = [];
  const fake = {
    once(event, callback) {
      if (event === "close") queueMicrotask(() => callback(0, null));
      return fake;
    },
  };
  const tests = await runPackageTests({ spawnProcess: (...args) => { calls.push(args); return fake; } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], process.execPath);
  assert.deepEqual(calls[0][1], ["--test", "--test-concurrency=1", ...tests.tests]);
  assert.equal(calls[0][2].shell, false);
});

test("a .test.mjs file outside the safe name pattern is refused, never silently omitted", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "stardew-action-tests-"));
  try {
    await writeFile(path.join(directory, "good.test.mjs"), "// requires-game-folder: needs a licensed game folder for this test");
    await writeFile(path.join(directory, "Bad_Name.test.mjs"), "// a test the runner must not ignore");
    await assert.rejects(
      () => listPackageTests({ environment: {}, directory }),
      /stardew_action_test_launcher_unsafe_test_name/,
    );
    await rm(path.join(directory, "Bad_Name.test.mjs"));
    const clean = await listPackageTests({ environment: {}, directory });
    assert.deepEqual(clean.tests, []);
    assert.deepEqual(clean.blocked.map((entry) => entry.entry), ["tests/good.test.mjs"]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
