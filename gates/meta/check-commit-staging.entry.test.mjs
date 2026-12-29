import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const GATE = resolve(dirname(fileURLToPath(import.meta.url)), "check-commit-staging.mjs");

function git(cwd, ...args) {
  return execFileSync("git", ["-c", "user.name=Gate Test", "-c", "user.email=gate@example.invalid", ...args], {
    cwd,
    encoding: "utf8",
  });
}

function withStagedPair(run) {
  const root = mkdtempSync(join(tmpdir(), "commit-staging-gate-"));
  try {
    git(root, "init", "--quiet");
    writeFileSync(join(root, "mine.txt"), "one\n");
    writeFileSync(join(root, "theirs.txt"), "two\n");
    git(root, "add", "mine.txt", "theirs.txt");
    return run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("the entry point fails when the staged set sweeps in a path the commit did not name", () => {
  withStagedPair((cwd) => {
    const result = spawnSync(process.execPath, [GATE, "--", "mine.txt"], { cwd, encoding: "utf8" });
    assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
    assert.match(result.stderr, /staged but not named by this commit \(another lane's work\?\): theirs\.txt/u);
    assert.match(result.stdout, /the staged set and the named paths differ/u);
  });
});

test("the entry point passes when the staged set is exactly the named paths", () => {
  withStagedPair((cwd) => {
    const result = spawnSync(process.execPath, [GATE, "--", "mine.txt", "theirs.txt"], { cwd, encoding: "utf8" });
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    assert.match(result.stdout, /the staged set is exactly the 2 named path\(s\)/u);
  });
});
