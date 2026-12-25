import assert from "node:assert/strict";
import { lstat, mkdir, readdir, rmdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { cleanupAtomicDirectory, commitAtomicDirectory, prepareAtomicDirectory } from "./atomic-directory.mjs";
import { canonicalTestRoot, removeTestRoot } from "./canonical-test-root.mjs";

async function cleanup(root) {
  const stack = [{ path: root, visited: false }];
  while (stack.length) {
    const item = stack.pop();
    const state = await lstat(item.path).catch((error) => (error?.code === "ENOENT" ? null : Promise.reject(error)));
    if (!state) continue;
    if (!state.isDirectory() || state.isSymbolicLink()) {
      await unlink(item.path);
      continue;
    }
    if (!item.visited) {
      stack.push({ path: item.path, visited: true });
      for (const name of await readdir(item.path)) stack.push({ path: path.join(item.path, name), visited: false });
    } else await rmdir(item.path);
  }
}
async function withRoot(run) {
  const root = canonicalTestRoot("atomic-directory-");
  try {
    await run(root);
  } finally {
    await cleanup(root);
    removeTestRoot(root);
  }
}

test("atomically publishes one exclusive directory", async () =>
  withRoot(async (root) => {
    const output = path.join(root, "nested", "bundle");
    const transaction = await prepareAtomicDirectory(output);
    await writeFile(path.join(transaction.stagingPath, "receipt.json"), "{}");
    await commitAtomicDirectory(transaction);
    assert.deepEqual(await readdir(output), ["receipt.json"]);
    await assert.rejects(prepareAtomicDirectory(output), /atomic_directory_output_exists/);
  }));

test("cleanup only accepts empty owned staging by default", async () =>
  withRoot(async (root) => {
    const transaction = await prepareAtomicDirectory(path.join(root, "bundle"));
    await writeFile(path.join(transaction.stagingPath, "unexpected"), "x");
    await assert.rejects(cleanupAtomicDirectory(transaction), /atomic_directory_staging_not_empty/);
    await unlink(path.join(transaction.stagingPath, "unexpected"));
    await cleanupAtomicDirectory(transaction);
    await assert.rejects(lstat(transaction.stagingPath), { code: "ENOENT" });
  }));

test("supports recursive cleanup and caller error codes", async () =>
  withRoot(async (root) => {
    const transaction = await prepareAtomicDirectory(path.join(root, "bundle"), { code: "ci_snapshot" });
    await mkdir(path.join(transaction.stagingPath, "nested"));
    await writeFile(path.join(transaction.stagingPath, "nested", "unexpected"), "x");
    await cleanupAtomicDirectory(transaction, { recursive: true });
    await assert.rejects(lstat(transaction.stagingPath), { code: "ENOENT" });

    const missing = await prepareAtomicDirectory(path.join(root, "another", "bundle"), {
      code: "ci_snapshot",
      create: false,
    });
    assert.equal(missing.stagingPath.endsWith(`.staging-${missing.stagingPath.split(".staging-").at(-1)}`), true);
    await assert.rejects(commitAtomicDirectory(missing), /ci_snapshot_temporary_output_invalid/);
  }));

test("invalid output paths and forged or reused transaction handles are refused by name", async () =>
  withRoot(async (root) => {
    for (const value of ["", "relative/bundle", `${root}\0bundle`, null, 42]) {
      await assert.rejects(prepareAtomicDirectory(value), /atomic_directory_invalid_input/);
    }
    await assert.rejects(
      commitAtomicDirectory(Object.freeze({ finalPath: "forged" })),
      /atomic_directory_transaction_invalid/,
    );
    await assert.rejects(cleanupAtomicDirectory({}), /atomic_directory_transaction_invalid/);

    const output = path.join(root, "single-use");
    const transaction = await prepareAtomicDirectory(output);
    await commitAtomicDirectory(transaction);
    await assert.rejects(commitAtomicDirectory(transaction), /atomic_directory_transaction_consumed/);
    await assert.rejects(cleanupAtomicDirectory(transaction), /atomic_directory_transaction_consumed/);
    await assert.rejects(prepareAtomicDirectory(output), /atomic_directory_output_exists/);
    assert.deepEqual(await readdir(output), []);
  }));

test("an unmaterialised create-false staging slot cleans as absent and is then consumed", async () =>
  withRoot(async (root) => {
    const transaction = await prepareAtomicDirectory(path.join(root, "not-created"), { create: false });
    await assert.rejects(commitAtomicDirectory(transaction), /atomic_directory_staging_invalid/);
    await cleanupAtomicDirectory(transaction);
    await assert.rejects(lstat(transaction.stagingPath), { code: "ENOENT" });
    await assert.rejects(cleanupAtomicDirectory(transaction), /atomic_directory_transaction_consumed/);
    await assert.rejects(commitAtomicDirectory(transaction), /atomic_directory_transaction_consumed/);
  }));

test("commit refuses an output that appeared after prepare, and non-directory parents are named", async () =>
  withRoot(async (root) => {
    const file = path.join(root, "not-a-directory");
    await writeFile(file, "x");
    await assert.rejects(prepareAtomicDirectory(path.join(file, "bundle")), /atomic_directory_parent_invalid/);
    await assert.rejects(
      prepareAtomicDirectory(path.join(file, "bundle"), { code: "ci_snapshot" }),
      /ci_snapshot_output_root_invalid/,
    );

    const existing = path.join(root, "existing");
    await mkdir(existing);
    await assert.rejects(prepareAtomicDirectory(existing), /atomic_directory_output_exists/);

    const raced = await prepareAtomicDirectory(path.join(root, "raced"));
    await mkdir(raced.finalPath);
    await assert.rejects(commitAtomicDirectory(raced), /atomic_directory_output_exists/);
    await cleanupAtomicDirectory(raced, { recursive: true });
    await assert.rejects(lstat(raced.stagingPath), { code: "ENOENT" });
    assert.deepEqual(await readdir(raced.finalPath), []);
  }));
