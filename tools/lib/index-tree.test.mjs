import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { canonicalTestRoot, removeTestRoot } from "./canonical-test-root.mjs";
import { materializeIndexTree } from "./index-tree.mjs";

function runGit(cwd, args, env = process.env) {
  return execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
}

test(
  "materializeIndexTree with repository: true never corrupts parent .git/config when hook GIT_* env is set",
  { timeout: 30_000 },
  () => {
    const repo = canonicalTestRoot("index-tree-parent-");
    const prevEnv = {
      GIT_DIR: process.env.GIT_DIR,
      GIT_WORK_TREE: process.env.GIT_WORK_TREE,
      GIT_INDEX_FILE: process.env.GIT_INDEX_FILE,
      GIT_COMMON_DIR: process.env.GIT_COMMON_DIR,
    };
    let tree = null;
    try {
      runGit(repo, ["init", "-q"]);
      runGit(repo, ["config", "user.email", "test@example.com"]);
      runGit(repo, ["config", "user.name", "Test"]);
      mkdirSync(join(repo, "src"), { recursive: true });
      writeFileSync(join(repo, "src", "index.js"), "export const x = 1;\n");
      runGit(repo, ["add", "src/index.js"]);
      runGit(repo, ["commit", "-q", "-m", "init"]);

      // Simulate `git commit` hook child environment: GIT_DIR points directly at the parent repo's .git.
      process.env.GIT_DIR = join(repo, ".git");
      process.env.GIT_INDEX_FILE = join(repo, ".git", "index");
      delete process.env.GIT_WORK_TREE;
      delete process.env.GIT_COMMON_DIR;

      tree = materializeIndexTree({ root: repo, repository: true });
      assert.equal(tree.error, undefined, `expected clean materialization, got ${tree.error}`);

      const configAfter = readFileSync(join(repo, ".git", "config"), "utf8");
      assert.doesNotMatch(
        configAfter,
        /\bworktree\s*=/u,
        "parent .git/config must not gain core.worktree pointing at temp tree",
      );
      assert.doesNotMatch(configAfter, /\bbare\s*=\s*true\b/u, "parent .git/config must not become core.bare=true");

      delete process.env.GIT_DIR;
      delete process.env.GIT_INDEX_FILE;
      assert.equal(runGit(repo, ["status", "--porcelain"]), "", "parent checkout must stay a valid git work tree");
      assert.ok(runGit(tree.root, ["ls-files", "--others"]).length === 0, "materialized repo has its own clean index");
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      tree?.dispose?.();
      removeTestRoot(repo);
    }
  },
);

test("materializeIndexTree accepts a linked checkout whose canonical path git reports", () => {
  const repo = canonicalTestRoot("index-tree-linked-");
  const link = join(repo, "..", `index-tree-link-${process.pid}`);
  let tree = null;
  try {
    runGit(repo, ["init", "-q"]);
    runGit(repo, ["config", "user.email", "test@example.com"]);
    runGit(repo, ["config", "user.name", "Test"]);
    writeFileSync(join(repo, "tracked.txt"), "content\n");
    runGit(repo, ["add", "tracked.txt"]);
    runGit(repo, ["commit", "-q", "-m", "init"]);
    symlinkSync(repo, link, process.platform === "win32" ? "junction" : "dir");
    tree = materializeIndexTree({ root: link });
    assert.equal(tree.error, undefined, `linked checkout must resolve to the same tree: ${tree.error}`);
  } finally {
    tree?.dispose?.();
    try {
      unlinkSync(link);
    } catch {}
    removeTestRoot(repo);
  }
});
