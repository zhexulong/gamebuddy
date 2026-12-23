/**
 * Falsifiers for `tools/verify-clean.mjs`, each on a real `git init` repository and through the real CLI or library.
 *
 * The defect is a measurement reading the wrong tree: a shared checkout's uncommitted file makes a gate that HEAD
 * passes go red. A wrapper that merely ignored dirty work would pass the first case for the wrong reason, so the same
 * suite also pins that (a) a committed red state still fails, (b) dirty paths are still printed as their own delta,
 * (c) an unresolvable revision or a non-repository blocks with exit 2, and (d) a worktree with modified bytes or the
 * wrong revision is refused before any command runs.
 *
 * red-proof: inject  an unrelated untracked test file, a staged-only file and a modified tracked file in the source
 *                    checkout -> running the gate directly is red; running it under `verify-clean` at HEAD is green
 *                    and the delta names all three paths
 * red-proof: inject  a committed bad state -> the clean-snapshot command fails with its own exit code and output, so
 *                    the wrapper cannot pass by construction
 * red-proof: inject  a dirty snapshot worktree or a wrong revision -> `assertCleanSnapshot` names the refusal instead
 *                    of returning null; a non-existent command blocks with exit 2 rather than a pass
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { assertCleanSnapshot, gitRunner, runCleanSnapshot } from "./verify-clean.mjs";

const VERIFY_CLEAN = fileURLToPath(new URL("./verify-clean.mjs", import.meta.url));
const roots = [];

test.after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function isolatedGitEnv(root) {
  const env = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: join(root, "no-global-gitconfig"),
  };
  for (const key of [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_COMMON_DIR",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  ])
    delete env[key];
  return env;
}

function git(root, args) {
  const outcome = spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
    env: isolatedGitEnv(root),
  });
  if (outcome.status !== 0)
    throw new Error(`git ${args.join(" ")} failed in ${root}: ${outcome.stderr ?? outcome.stdout}`);
  return outcome.stdout;
}

function writeFiles(root, files) {
  for (const [relative, contents] of Object.entries(files)) {
    const full = join(root, relative);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, contents, "utf8");
  }
}

function commitAll(root, message) {
  git(root, ["add", "-A"]);
  git(root, [
    "-c",
    "user.name=verify-clean-fixture",
    "-c",
    "user.email=verify-clean-fixture@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-q",
    "--no-verify",
    "-m",
    message,
  ]);
}

function makeRepository(files) {
  const root = mkdtempSync(join(tmpdir(), "verify-clean-repo-"));
  roots.push(root);
  git(root, ["init", "-q"]);
  writeFiles(root, files);
  commitAll(root, "fixture");
  return root;
}

const GATE_SOURCE = `import { existsSync, readFileSync } from "node:fs";
const state = readFileSync("state.txt", "utf8").trim();
if (state !== "ok") {
  console.error("gate_red:state=" + state);
  process.exit(1);
}
if (existsSync("other-lane.test.mjs")) {
  console.error("gate_red:untracked_probe_present");
  process.exit(1);
}
if (existsSync("staged-only.test.mjs")) {
  console.error("gate_red:staged_present");
  process.exit(1);
}
console.log("gate_green:" + state);
`;

function runCli(repo, extraArgs = [], env = isolatedGitEnv(repo)) {
  return spawnSync(process.execPath, [VERIFY_CLEAN, "--root", repo, ...extraArgs], {
    cwd: repo,
    encoding: "utf8",
    env,
  });
}

test("dirty unrelated files cannot turn a clean-snapshot gate red, and their delta is still reported", () => {
  const repo = makeRepository({ "state.txt": "ok\n", "gate.mjs": GATE_SOURCE });
  writeFiles(repo, {
    "other-lane.test.mjs": "// another lane's uncommitted test file\n",
    "staged-only.test.mjs": "// another lane's staged file\n",
  });
  git(repo, ["add", "staged-only.test.mjs"]);
  writeFileSync(join(repo, "state.txt"), "dirty-wip\n", "utf8");

  const direct = spawnSync(process.execPath, ["gate.mjs"], {
    cwd: repo,
    encoding: "utf8",
    env: isolatedGitEnv(repo),
  });
  assert.equal(direct.status, 1, "the source-tree gate is red, which is the defect being wrapped");
  assert.match(direct.stderr, /gate_red:state=dirty-wip/u);

  const clean = runCli(repo, ["--", "node", "gate.mjs"]);
  const output = `${clean.stdout}${clean.stderr}`;
  assert.equal(clean.status, 0, `the clean HEAD snapshot must pass:\n${output}`);
  assert.match(clean.stdout, /gate_green:ok/u);
  assert.match(clean.stdout, /dirty_paths=3 \(staged=1, unstaged=1, untracked=1\)/u);
  assert.match(clean.stdout, /clean_snapshot_delta: \[ M\] state\.txt/u);
  assert.match(clean.stdout, /clean_snapshot_delta: \[A \] staged-only\.test\.mjs/u);
  assert.match(clean.stdout, /clean_snapshot_delta: \[\?\?\] other-lane\.test\.mjs/u);
  assert.match(clean.stdout, /clean_snapshot: passed exit=0/u);
  assert.doesNotMatch(output, /gate_red|dirty-wip|untracked_probe_present|staged_present/u);
  assert.equal(existsSync(join(repo, "other-lane.test.mjs")), true, "the wrapper must not touch the source worktree");
});

test("a committed red state still fails in the clean snapshot, so the wrapper cannot always pass", () => {
  const repo = makeRepository({ "state.txt": "bad\n", "gate.mjs": GATE_SOURCE });
  const outcome = runCli(repo, ["--", "node", "gate.mjs"]);
  const output = `${outcome.stdout}${outcome.stderr}`;
  assert.equal(outcome.status, 1, output);
  assert.match(output, /gate_red:state=bad/u);
  assert.match(outcome.stdout, /clean_snapshot: failed exit=1/u);
  assert.match(outcome.stdout, /clean_snapshot_delta: none - source worktree matches HEAD/u);
});

test("a blocked snapshot names its code, exits 2, and still prints the dirty delta", () => {
  const repo = makeRepository({ "state.txt": "ok\n", "gate.mjs": GATE_SOURCE });
  writeFileSync(join(repo, "notes.txt"), "another lane's notes\n", "utf8");

  const unresolved = runCli(repo, ["--rev", "does-not-exist", "--", "node", "gate.mjs"]);
  const unresolvedOutput = `${unresolved.stdout}${unresolved.stderr}`;
  assert.equal(unresolved.status, 2, unresolvedOutput);
  assert.match(unresolvedOutput, /clean_snapshot_blocked: clean_snapshot_ref_unresolved/u);
  assert.match(unresolvedOutput, /clean_snapshot_delta: \[\?\?\] notes\.txt/u);
  assert.doesNotMatch(unresolvedOutput, /gate_green/u, "a blocked snapshot must not run the command");

  const notRepository = mkdtempSync(join(tmpdir(), "verify-clean-not-repo-"));
  roots.push(notRepository);
  const notRepoEnv = isolatedGitEnv(notRepository);
  notRepoEnv.GIT_CEILING_DIRECTORIES = dirname(notRepository);
  const nonRepo = spawnSync(process.execPath, [VERIFY_CLEAN, "--root", notRepository, "--", "node", "gate.mjs"], {
    cwd: notRepository,
    encoding: "utf8",
    env: notRepoEnv,
  });
  const nonRepoOutput = `${nonRepo.stdout}${nonRepo.stderr}`;
  assert.equal(nonRepo.status, 2, nonRepoOutput);
  assert.match(nonRepoOutput, /clean_snapshot_blocked: clean_snapshot_not_a_repository/u);
});

test("the cleanliness proof refuses a worktree with modified bytes or the wrong revision", () => {
  const repo = makeRepository({ "state.txt": "ok\n" });
  const revision = git(repo, ["rev-parse", "HEAD"]).trim();
  const scratch = mkdtempSync(join(tmpdir(), "verify-clean-worktree-"));
  roots.push(scratch);
  const worktree = join(scratch, "wt");
  git(repo, ["worktree", "add", "--detach", worktree, revision]);
  try {
    const gitFn = gitRunner({ root: repo });
    assert.equal(assertCleanSnapshot({ git: gitFn, worktree, revision }), null);
    writeFileSync(join(worktree, "state.txt"), "changed\n", "utf8");
    const dirty = assertCleanSnapshot({ git: gitFn, worktree, revision });
    assert.notEqual(dirty, null);
    assert.equal(dirty.code, "clean_snapshot_tree_dirty");
    assert.match(dirty.detail, /state\.txt/u);
    writeFileSync(join(worktree, "state.txt"), "ok\n", "utf8");
    const wrong = assertCleanSnapshot({ git: gitFn, worktree, revision: "f".repeat(40) });
    assert.notEqual(wrong, null);
    assert.equal(wrong.code, "clean_snapshot_wrong_revision");
  } finally {
    git(repo, ["worktree", "remove", "--force", worktree]);
    git(repo, ["worktree", "prune"]);
  }
});

test("the snapshot worktree is removed after the run and non-zero exits propagate", () => {
  const repo = makeRepository({
    "state.txt": "ok\n",
    "gate.mjs": GATE_SOURCE,
    "red.mjs": 'console.error("command_red"); process.exit(7);\n',
  });
  const container = mkdtempSync(join(tmpdir(), "verify-clean-container-"));
  roots.push(container);

  const passed = runCleanSnapshot({
    root: repo,
    command: "node",
    args: ["gate.mjs"],
    container,
    stdio: "pipe",
  });
  assert.equal(passed.status, "passed", JSON.stringify(passed));
  assert.equal(passed.exitCode, 0);
  assert.match(passed.stdout, /gate_green:ok/u);
  assert.equal(passed.delta.dirtyPaths, 0);
  assert.equal(passed.links, 0);
  assert.equal(existsSync(passed.worktree), false, "snapshot worktree must be removed after a pass");
  assert.deepEqual(readdirSync(container), [], "the container must hold no leftover snapshot directory");

  const failed = runCleanSnapshot({
    root: repo,
    command: "node",
    args: ["red.mjs"],
    container,
    stdio: "pipe",
  });
  assert.equal(failed.status, "failed", JSON.stringify(failed));
  assert.equal(failed.exitCode, 7);
  assert.match(failed.stderr, /command_red/u);
  assert.equal(existsSync(failed.worktree), false, "snapshot worktree must be removed after a red command");

  const missing = runCleanSnapshot({
    root: repo,
    command: "definitely-not-a-real-command-xyz",
    container,
    stdio: "pipe",
  });
  assert.equal(missing.status, "blocked", JSON.stringify(missing));
  assert.equal(missing.exitCode, 2);
  assert.equal(missing.code, "clean_snapshot_command_unavailable");
  assert.equal(existsSync(missing.worktree), false, "snapshot worktree must be removed after a blocked command");
});

test("a dirty private design mount is measured at its own clean HEAD and reported separately", () => {
  const scriptLines = [
    'import { readFileSync } from "node:fs";',
    'const text = readFileSync("design/doc.txt", "utf8").trim();',
    'if (text !== "committed") { console.error("dirty_design_read:" + text); process.exit(9); }',
    'process.stdout.write("design_head_ok:" + text + String.fromCharCode(10));',
  ];
  const repo = makeRepository({
    ".gitignore": "design/",
    "state.txt": "ok",
    "read-design.mjs": scriptLines.join(String.fromCharCode(10)) + String.fromCharCode(10),
  });
  const design = join(repo, "design");
  mkdirSync(design);
  git(design, ["init", "-q"]);
  writeFiles(design, { "doc.txt": "committed\n" });
  commitAll(design, "design fixture");
  const designHead = git(design, ["rev-parse", "HEAD"]).trim();
  writeFileSync(join(design, "doc.txt"), "dirty\n", "utf8");
  const container = mkdtempSync(join(tmpdir(), "verify-clean-design-container-"));
  roots.push(container);
  const passed = runCleanSnapshot({
    root: repo,
    command: "node",
    args: ["read-design.mjs"],
    container,
    stdio: "pipe",
  });
  assert.equal(passed.status, "passed", JSON.stringify(passed));
  assert.match(passed.stdout, /design_head_ok:committed/u);
  assert.equal(passed.design.revision, designHead);
  assert.equal(passed.design.dirtyPaths, 1);
  assert.equal(readFileSync(join(design, "doc.txt"), "utf8"), "dirty\n");
  assert.equal(existsSync(passed.worktree), false);
  assert.deepEqual(readdirSync(container), []);
});
