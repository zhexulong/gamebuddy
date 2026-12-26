import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { prunePassedStage } from "./prune-stage.mjs";

function makeFixture() {
  const base = mkdtempSync(join(tmpdir(), "gb-prune-stage-"));
  const repoRoot = join(base, "repo");
  const outRoot = join(base, "run", "out");
  const stageRoot = join(base, "run", "out.stage");
  for (const dir of [
    repoRoot,
    outRoot,
    join(stageRoot, "worktree"),
    join(stageRoot, "root"),
    join(stageRoot, "artifact"),
    join(stageRoot, "browser-profile"),
    join(stageRoot, "logs"),
    join(stageRoot, "state"),
  ]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(join(outRoot, "README.txt"), "readme\n");
  writeFileSync(join(outRoot, "REPORT.txt"), "report\n");
  writeFileSync(join(stageRoot, "logs", "pin.log"), "keep\n");
  writeFileSync(join(stageRoot, "state", "run.json"), "{}\n");
  writeFileSync(join(stageRoot, "root", "big.bin"), "drop\n");
  writeFileSync(join(stageRoot, "artifact", "big.bin"), "drop\n");
  writeFileSync(join(stageRoot, "browser-profile", "cache.bin"), "drop\n");
  return { base, repoRoot, outRoot, stageRoot };
}

test("prunePassedStage skips when keepStage is true", () => {
  const fx = makeFixture();
  try {
    const res = prunePassedStage({ ...fx, expectedCommit: "abc", keepStage: true });
    assert.equal(res.status, "skipped");
    assert.equal(existsSync(join(fx.stageRoot, "root")), true);
  } finally {
    rmSync(fx.base, { recursive: true, force: true });
  }
});

test("prunePassedStage refuses when REPORT.txt or README.txt is missing", () => {
  const fx = makeFixture();
  try {
    rmSync(join(fx.outRoot, "REPORT.txt"));
    const res = prunePassedStage({ ...fx, expectedCommit: "abc" });
    assert.equal(res.status, "refused");
    assert.equal(res.reason, "report_artifacts_missing");
    assert.equal(existsSync(join(fx.stageRoot, "root")), true);
  } finally {
    rmSync(fx.base, { recursive: true, force: true });
  }
});

test("prunePassedStage refuses when stageRoot contains repoRoot", () => {
  const fx = makeFixture();
  try {
    const res = prunePassedStage({
      repoRoot: fx.repoRoot,
      outRoot: fx.outRoot,
      stageRoot: fx.base,
      expectedCommit: "abc",
    });
    assert.equal(res.status, "refused");
    assert.equal(res.reason, "unsafe_stage_root");
  } finally {
    rmSync(fx.base, { recursive: true, force: true });
  }
});

test("prunePassedStage refuses when worktree is dirty or on a branch or wrong commit", () => {
  const fx = makeFixture();
  try {
    const dirty = prunePassedStage({
      ...fx,
      expectedCommit: "abc",
      git: (_cwd, args) => {
        if (args[0] === "rev-parse") return { status: 0, stdout: "abc\n" };
        if (args[0] === "symbolic-ref") return { status: 1, stdout: "" };
        if (args[0] === "status") return { status: 0, stdout: " M file.ts\n" };
        return { status: 0, stdout: "" };
      },
    });
    assert.equal(dirty.status, "refused");
    assert.equal(dirty.reason, "worktree_dirty");

    const branched = prunePassedStage({
      ...fx,
      expectedCommit: "abc",
      git: (_cwd, args) => {
        if (args[0] === "rev-parse") return { status: 0, stdout: "abc\n" };
        if (args[0] === "symbolic-ref") return { status: 0, stdout: "main\n" };
        return { status: 0, stdout: "" };
      },
    });
    assert.equal(branched.status, "refused");
    assert.equal(branched.reason, "worktree_not_detached");

    const wrongSha = prunePassedStage({
      ...fx,
      expectedCommit: "abc",
      git: (_cwd, args) => {
        if (args[0] === "rev-parse") return { status: 0, stdout: "def\n" };
        return { status: 0, stdout: "" };
      },
    });
    assert.equal(wrongSha.status, "refused");
    assert.equal(wrongSha.reason, "worktree_commit_mismatch");
  } finally {
    rmSync(fx.base, { recursive: true, force: true });
  }
});

test("prunePassedStage removes bulky staging dirs and preserves logs/state and out/", () => {
  const fx = makeFixture();
  try {
    const res = prunePassedStage({
      ...fx,
      expectedCommit: "abc123",
      git: (_cwd, args) => {
        if (args[0] === "rev-parse") return { status: 0, stdout: "abc123\n" };
        if (args[0] === "symbolic-ref") return { status: 1, stdout: "" };
        if (args[0] === "status") return { status: 0, stdout: "" };
        if (args[0] === "worktree" && args[1] === "remove") {
          rmSync(args[2], { recursive: true, force: true });
          return { status: 0, stdout: "" };
        }
        return { status: 1, stdout: "" };
      },
    });
    assert.equal(res.status, "pruned");
    assert.deepEqual(res.removed, ["worktree", "root", "artifact", "browser-profile"]);
    assert.equal(existsSync(join(fx.stageRoot, "worktree")), false);
    assert.equal(existsSync(join(fx.stageRoot, "root")), false);
    assert.equal(existsSync(join(fx.stageRoot, "artifact")), false);
    assert.equal(existsSync(join(fx.stageRoot, "browser-profile")), false);
    assert.equal(existsSync(join(fx.stageRoot, "logs", "pin.log")), true);
    assert.equal(existsSync(join(fx.stageRoot, "state", "run.json")), true);
    assert.equal(existsSync(join(fx.outRoot, "REPORT.txt")), true);
  } finally {
    rmSync(fx.base, { recursive: true, force: true });
  }
});
