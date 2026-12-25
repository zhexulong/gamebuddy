#!/usr/bin/env node
/**
 * Clean-HEAD verification wrapper: run a local verification command inside a fresh detached git worktree at a
 * committed revision, and report the source checkout's uncommitted delta separately.
 *
 * WHY (measured 2026-12-22 in a shared lane checkout): `pnpm prelive --no-game` and gates such as
 * `gates/arch/check-tools-host-import-exports.mjs` read the live working tree. An unrelated lane's uncommitted test
 * file added two Host bindings (350 -> 352) and turned the clean HEAD's local verification red while HEAD itself was
 * clean and passed. The ladder's command set also is not CI's (`tools/check-local-ci-parity.mjs` records the declared
 * differences), so "green locally" needs a named tree rather than whichever bytes happen to be on disk.
 *
 * WHAT IT DOES
 *   1. reads `git status --porcelain=v1 -z --untracked-files=all` from the source checkout and keeps it as its own
 *      report: the delta is never silently ignored and never becomes part of the measured tree;
 *   2. resolves the requested revision (default HEAD) to a commit sha;
 *   3. `git worktree add --detach` a fresh throwaway worktree in the OS temp directory, proves it is that commit and
 *      clean (`git rev-parse HEAD`, `git status --porcelain`), and refuses to run otherwise;
 *   4. runs the command with the snapshot as its cwd, propagating its exit code;
 *   5. removes the worktree on every path and returns blocked (exit 2) if it cannot, because a leftover tree is not a
 *      verdict.
 *
 * Dependencies and pinned submodules are prepared only after the committed tree is proven clean: node_modules is
 * hard-link cloned inside the snapshot, a submodule is linked only when its checked-out HEAD is the commit the
 * revision's gitlink names, and the private design mount is materialized from its own committed HEAD in a detached
 * worktree (its dirty delta is reported separately). External mounts such as `ref` and the machine dependency trees
 * are named as machine inputs, not commit bytes. No build output (host/dist-test, native .dist, action-surface bin)
 * is copied from the source checkout; `prelive:clean` builds them inside the snapshot. Git's repository-binding
 * environment variables are removed for every child so an invoking hook's index cannot redirect its own readings.
 *
 * CI IS UNCHANGED: this is an opt-in local wrapper; no workflow runs it, and `pnpm prelive`/CI keep their behaviour.
 * The command is supplied by the caller, so this file carries no second command list; `prelive:clean` in
 * `package.json` wraps the ladder's existing `prelive` command.
 *
 * USAGE
 *   node tools/verify-clean.mjs [--root <dir>] [--rev <rev>] [--keep] -- <command> [args...]
 *   pnpm prelive:clean        # node tools/verify-clean.mjs -- node tools/run-prelive-clean.mjs
 *
 * Exit codes: 0 command passed; the command's own non-zero exit for a red command; 2 blocked (no snapshot / unclean
 * tree / cleanup failed / command unavailable). Dirty worktree paths are printed as `clean_snapshot_delta:` lines even
 * when the snapshot verdict is green.
 *
 * red-proof: inject  an unrelated untracked test file, a staged-only file and a modified tracked file on disk -> a gate
 *                    running in the source tree is red; the same gate under this wrapper is green at HEAD and the
 *                    delta prints `clean_snapshot_delta: ...` for each (tools/verify-clean.test.mjs)
 * red-proof: inject  a committed bad state -> the clean-snapshot command fails with its own exit code and output, so
 *                    the wrapper cannot pass by construction (tools/verify-clean.test.mjs)
 * red-proof: inject  a worktree holding modified bytes or the wrong revision -> `assertCleanSnapshot` refuses before
 *                    any command runs; an unresolvable revision or non-repository exits 2 naming its code
 */
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { containedChildEnvironment } from "./lib/crash-report-containment.mjs";
import { REPO_BINDING_ENV_KEYS } from "./lib/index-tree.mjs";
import { runWhenEntry } from "./scripts/cli-entry.mjs";

/** Dependency trees hard-linked into the snapshot so real paths remain inside the measured worktree. */
const HARDLINK_DEPENDENCY_TREES = Object.freeze(["node_modules", "host/node_modules", "dialogue-web/node_modules"]);

/** External reference mounts not owned by this repository; they are not commit bytes and are named as such. */
const DEPENDENCY_TREES = Object.freeze(["ref"]);

const GITLINK_RECORD = /^160000 commit ([0-9a-f]{40})\t(.+)$/u;
const OUTPUT_BUFFER_BYTES = 64 * 1024 * 1024;

function firstLine(text) {
  const line = String(text ?? "")
    .split(/\r?\n/u)
    .map((entry) => entry.trim())
    .find((entry) => entry !== "");
  return line === undefined ? "" : line.slice(0, 240);
}

function isolatedEnvironment(base = process.env) {
  const env = { ...base };
  for (const key of REPO_BINDING_ENV_KEYS) delete env[key];
  return containedChildEnvironment(env);
}

function blocked(code, detail, extra = {}) {
  return { status: "blocked", exitCode: 2, code, detail, ...extra };
}

/** A git command runner whose failures are values, so every caller decides what a failed reading means. */
export function gitRunner({ root = process.cwd(), env = process.env, spawn = spawnSync } = {}) {
  return (args, cwd = root) => {
    const outcome = spawn("git", args, {
      cwd,
      encoding: "utf8",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: OUTPUT_BUFFER_BYTES,
      env: isolatedEnvironment(env),
    });
    return {
      status: typeof outcome.status === "number" ? outcome.status : 1,
      stdout: outcome.stdout ?? "",
      stderr: outcome.stderr ?? "",
      error: outcome.error ?? null,
    };
  };
}

/** `git status --porcelain=v1 -z --untracked-files=all`, records split and decoded by the format's own rules. */
export function parseWorktreeDelta(output) {
  const fields = String(output ?? "").split("\0");
  const entries = [];
  for (let index = 0; index < fields.length; index += 1) {
    const record = fields[index];
    if (record === "") continue;
    const code = record.slice(0, 2);
    const path = record.slice(3);
    const untracked = code === "??";
    let from = null;
    if (/[RC]/u.test(code)) {
      from = fields[index + 1] ?? null;
      index += 1;
    }
    entries.push({
      code,
      path,
      ...(from === null ? {} : { from }),
      staged: !untracked && code[0] !== " ",
      unstaged: !untracked && code[1] !== " ",
      untracked,
    });
  }
  return entries;
}

function summariseDelta(entries) {
  return {
    entries,
    dirtyPaths: entries.length,
    staged: entries.filter((entry) => entry.staged).length,
    unstaged: entries.filter((entry) => entry.unstaged).length,
    untracked: entries.filter((entry) => entry.untracked).length,
  };
}

/**
 * The snapshot's own proof: HEAD is the resolved commit and `status --porcelain` reports nothing. `null` when both
 * hold; a named refusal otherwise. The worktree is fresh, so any other content came from something writing into it
 * and is not the commit's bytes.
 */
export function assertCleanSnapshot({ git, worktree, revision }) {
  const head = git(["rev-parse", "HEAD"], worktree);
  const resolved = head.stdout.trim();
  if (head.status !== 0 || resolved !== revision)
    return {
      code: "clean_snapshot_wrong_revision",
      detail: `${worktree} is at ${resolved || "(unreadable)"}, not ${revision}`,
    };
  const status = git(["status", "--porcelain", "--untracked-files=all"], worktree);
  if (status.status !== 0)
    return {
      code: "clean_snapshot_status_unreadable",
      detail: firstLine(status.stderr) || "git status failed in the snapshot",
    };
  const dirty = status.stdout
    .split(/\r?\n/u)
    .map((line) => line.trimEnd())
    .filter((line) => line !== "");
  if (dirty.length > 0)
    return {
      code: "clean_snapshot_tree_dirty",
      detail: `${dirty.length} path(s) differ from ${revision}: ${dirty.slice(0, 3).join(" · ")}`,
    };
  return null;
}

function createJunction(source, link) {
  if (existsSync(link)) {
    try {
      if (readdirSync(link).length > 0) return false;
      rmdirSync(link);
    } catch {
      return false;
    }
  }
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(source, link, "junction");
  return true;
}

/** Put a snapshot on the repository drive when the OS temp directory is on another Windows drive, so
 * dependency-cruiser's resolution of absolute pnpm links does not concatenate a C: cwd with E: paths. */
export function defaultSnapshotContainer(repoRoot) {
  const repoDrive = /^([A-Za-z]:)/u.exec(resolve(repoRoot))?.[1]?.toLowerCase();
  const temp = tmpdir();
  const tempDrive = /^([A-Za-z]:)/u.exec(resolve(temp))?.[1]?.toLowerCase();
  if (process.platform === "win32" && repoDrive !== undefined && tempDrive !== undefined && repoDrive !== tempDrive)
    return join(repoRoot, ".tmp", "verify-clean-snapshots");
  return temp;
}

function linkDependencyTrees({ root, worktree }) {
  const links = [];
  for (const relative of DEPENDENCY_TREES) {
    const source = join(root, relative);
    if (!existsSync(source)) continue;
    const link = join(worktree, relative);
    if (createJunction(source, link)) links.push(link);
  }
  return links;
}

function cloneTreeWithLinks(sourceRoot, destinationRoot, source, destination) {
  const state = lstatSync(source);
  if (state.isSymbolicLink()) {
    const link = readlinkSync(source);
    const resolvedSource = resolve(dirname(source), link);
    const insideSource = resolvedSource === sourceRoot || resolvedSource.startsWith(sourceRoot + sep);
    const rewritten =
      isAbsolute(link) && insideSource ? join(destinationRoot, relative(sourceRoot, resolvedSource)) : link;
    const target = resolve(dirname(destination), rewritten);
    let directory = false;
    try {
      directory = statSync(source).isDirectory();
    } catch {}
    if (process.platform === "win32" && directory) {
      symlinkSync(target, destination, "junction");
    } else {
      try {
        symlinkSync(rewritten, destination, directory ? "dir" : "file");
      } catch {
        if (directory) throw new Error("clean_snapshot_dependency_link_failed");
        copyFileSync(source, destination);
      }
    }
    return;
  }
  if (state.isDirectory()) {
    mkdirSync(destination, { recursive: true });
    for (const entry of readdirSync(source)) {
      cloneTreeWithLinks(sourceRoot, destinationRoot, join(source, entry), join(destination, entry));
    }
    return;
  }
  try {
    linkSync(source, destination);
  } catch {
    copyFileSync(source, destination);
  }
}

function hardlinkDependencyTrees({ root, worktree }) {
  const copied = [];
  for (const name of HARDLINK_DEPENDENCY_TREES) {
    const source = join(root, name);
    if (!existsSync(source)) continue;
    const destination = join(worktree, name);
    mkdirSync(dirname(destination), { recursive: true });
    cloneTreeWithLinks(root, worktree, source, destination);
    copied.push(destination);
  }
  return copied;
}

function sameCanonicalPath(left, right) {
  const canonical = (value) => {
    try {
      return realpathSync.native(value);
    } catch {
      return resolve(value);
    }
  };
  const [a, b] = [canonical(left), canonical(right)];
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** Materialize the private design documentation mount from its own committed HEAD, not its dirty worktree. */
function prepareDesignWorktree({ root, worktree, git }) {
  const designRoot = join(root, "design");
  if (!existsSync(designRoot)) return null;
  const top = git(["rev-parse", "--show-toplevel"], designRoot);
  const designTop = top.stdout.trim();
  if (top.status !== 0 || designTop === "" || !sameCanonicalPath(designTop, designRoot))
    throw new Error("clean_snapshot_design_not_repository:design must be its own git worktree");
  const head = git(["rev-parse", "HEAD"], designRoot);
  const revision = head.stdout.trim();
  if (head.status !== 0 || !/^[0-9a-f]{40}$/u.test(revision)) throw new Error("clean_snapshot_design_head_unresolved");
  const dirty = git(["status", "--porcelain=v1", "--untracked-files=all"], designRoot);
  const dirtyPaths =
    dirty.status === 0 ? dirty.stdout.split(String.fromCharCode(10)).filter((line) => line.trim() !== "").length : null;
  const target = join(worktree, "design");
  const added = git(["worktree", "add", "--detach", target, revision], designRoot);
  if (added.status !== 0) {
    rmSync(target, { recursive: true, force: true });
    throw new Error(`clean_snapshot_design_worktree_failed:${firstLine(added.stderr) || firstLine(added.stdout)}`);
  }
  const clean = git(["status", "--porcelain=v1"], target);
  if (clean.status !== 0 || clean.stdout.trim() !== "") {
    throw new Error("clean_snapshot_design_worktree_not_clean");
  }
  return { repoRoot: designRoot, path: target, revision, dirtyPaths };
}

function removeDesignWorktree(design) {
  if (design === null) return true;
  spawnSync("git", ["worktree", "remove", "--force", design.path], {
    cwd: design.repoRoot,
    encoding: "utf8",
    windowsHide: true,
    env: isolatedEnvironment(process.env),
  });
  try {
    removeTree(design.path);
  } catch {
    // Git worktree remove above already owned the disposal; a live foreign handle is reported by the caller.
  }
  spawnSync("git", ["worktree", "prune"], {
    cwd: design.repoRoot,
    encoding: "utf8",
    windowsHide: true,
    env: isolatedEnvironment(process.env),
  });
  return !existsSync(design.path);
}

function linkPinnedSubmodules({ root, worktree, revision, git }) {
  const links = [];
  const tree = git(["ls-tree", "-r", revision], root);
  if (tree.status !== 0) return links;
  for (const line of tree.stdout.split(/\r?\n/u)) {
    const match = GITLINK_RECORD.exec(line);
    if (match === null) continue;
    const source = join(root, match[2]);
    if (!existsSync(source)) continue;
    const head = git(["rev-parse", "HEAD"], source);
    if (head.status !== 0 || head.stdout.trim() !== match[1]) continue;
    const link = join(worktree, match[2]);
    if (createJunction(source, link)) links.push(link);
  }
  return links;
}

function removeJunction(link) {
  try {
    unlinkSync(link);
  } catch {
    // Already gone, or never created.
  }
}

function removeTree(path) {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 30, retryDelay: 500 });
  } catch (error) {
    if (existsSync(path)) throw error;
  }
}

export function removeWorktree({ git, root, worktree }) {
  const removed = git(["worktree", "remove", "--force", worktree], root);
  if (removed.status !== 0) removeTree(worktree);
  if (existsSync(worktree)) removeTree(worktree);
  git(["worktree", "prune"], root);
  return !existsSync(worktree);
}

function uniqueWorktreePath(container) {
  mkdirSync(container, { recursive: true });
  const path = mkdtempSync(join(container, "gb-clean-snapshot-"));
  rmdirSync(path);
  return path;
}

/** Resolve the repository, its uncommitted delta and the commit to measure, or refuse with a named code. */
function prepareSnapshotTarget({ root, rev, env, spawn }) {
  const git = gitRunner({ root, env, spawn });
  const top = git(["rev-parse", "--show-toplevel"], root);
  if (top.error?.code === "ENOENT")
    return { refused: blocked("clean_snapshot_git_unavailable", "`git` is not on PATH in this shell") };
  if (top.status !== 0)
    return {
      refused: blocked(
        "clean_snapshot_not_a_repository",
        `${root} is not a git worktree (${firstLine(top.stderr) || "git rev-parse failed"})`,
      ),
    };
  const repoRoot = resolve(top.stdout.trim());
  const status = git(["status", "--porcelain=v1", "-z", "--untracked-files=all"], repoRoot);
  if (status.status !== 0)
    return {
      refused: blocked("clean_snapshot_delta_unreadable", firstLine(status.stderr) || "git status failed"),
    };
  const delta = summariseDelta(parseWorktreeDelta(status.stdout));
  const resolved = git(["rev-parse", "--verify", "--quiet", `${rev}^{commit}`], repoRoot);
  const sha = resolved.stdout.trim();
  if (resolved.status !== 0 || !/^[0-9a-f]{40}$/u.test(sha)) {
    const reason = firstLine(resolved.stderr);
    return {
      refused: blocked(
        "clean_snapshot_ref_unresolved",
        `${rev} does not resolve to a commit${reason === "" ? "" : ` (${reason})`}`,
        { root: repoRoot, rev, delta },
      ),
    };
  }
  return { git, repoRoot, delta, sha };
}

function runSnapshotChild({ command, args, worktree, env, spawn, stdio }) {
  const executable = command === "node" ? process.execPath : command;
  const startedAt = Date.now();
  const outcome = spawn(executable, args, {
    cwd: worktree,
    encoding: "utf8",
    windowsHide: true,
    stdio,
    maxBuffer: OUTPUT_BUFFER_BYTES,
    env: isolatedEnvironment(env),
  });
  const ms = Date.now() - startedAt;
  if (outcome.error?.code === "ENOENT")
    return {
      refused: blocked(
        "clean_snapshot_command_unavailable",
        `\`${command}\` is not executable here (${outcome.error.message})`,
        { ms },
      ),
    };
  if (outcome.error !== undefined && typeof outcome.status !== "number")
    return { refused: blocked("clean_snapshot_run_failed", outcome.error.message, { ms }) };
  const exitCode = typeof outcome.status === "number" ? outcome.status : 1;
  return {
    result: {
      status: exitCode === 0 ? "passed" : "failed",
      exitCode,
      signal: outcome.signal ?? null,
      stdout: outcome.stdout ?? "",
      stderr: outcome.stderr ?? "",
      ms,
    },
  };
}

/** Add the shared base fields to a child result or refusal, so a blocked run still names its worktree and delta. */
function withBase(entry, base, linkCount) {
  return { ...entry, ...base, links: linkCount };
}

/**
 * Run one command in a clean detached worktree at `rev` and report the source tree's delta separately.
 *
 * `onSnapshotReady` is called after the clean proof and dependency links, immediately before the command starts, so
 * a caller can print the delta before a long-running child writes.
 */
export function runCleanSnapshot({
  root = process.cwd(),
  rev = "HEAD",
  command,
  args = [],
  container = null,
  keep = false,
  env = process.env,
  spawn = spawnSync,
  stdio = "inherit",
  onSnapshotReady = null,
} = {}) {
  if (typeof command !== "string" || command.trim() === "")
    return blocked("clean_snapshot_command_missing", "a command is required after `--`");
  const target = prepareSnapshotTarget({ root, rev, env, spawn });
  if (target.refused !== undefined) return target.refused;
  const { git, repoRoot, delta, sha } = target;
  const worktree = uniqueWorktreePath(container ?? defaultSnapshotContainer(repoRoot));
  const base = { root: repoRoot, rev, revision: sha, delta, worktree, command, args };
  const added = git(["worktree", "add", "--detach", worktree, sha], repoRoot);
  if (added.status !== 0) {
    rmSync(worktree, { recursive: true, force: true });
    const detail = `${firstLine(added.stderr) || firstLine(added.stdout) || "git worktree add failed"} (path ${worktree})`;
    return blocked("clean_snapshot_worktree_add_failed", detail, base);
  }
  const links = [];
  let design = null;
  let result = null;
  try {
    const refused = assertCleanSnapshot({ git, worktree, revision: sha });
    if (refused !== null) {
      result = withBase(blocked(refused.code, refused.detail), base, 0);
    } else {
      links.push(...linkDependencyTrees({ root: repoRoot, worktree }));
      links.push(...linkPinnedSubmodules({ root: repoRoot, worktree, revision: sha, git }));
      hardlinkDependencyTrees({ root: repoRoot, worktree });
      design = prepareDesignWorktree({ root: repoRoot, worktree, git });
      if (design !== null) base.design = { revision: design.revision, dirtyPaths: design.dirtyPaths };
      if (typeof onSnapshotReady === "function") onSnapshotReady({ ...base, links: links.length });
      const child = runSnapshotChild({ command, args, worktree, env, spawn, stdio });
      result = withBase(child.refused ?? child.result, base, links.length);
    }
  } catch (error) {
    result = blocked("clean_snapshot_threw", error instanceof Error ? error.message : String(error), base);
  } finally {
    if (keep) {
      result = { ...result, kept: true };
    } else {
      const designRemoved = removeDesignWorktree(design);
      for (const link of links.reverse()) removeJunction(link);
      if (!designRemoved)
        result = blocked(
          "clean_snapshot_cleanup_failed",
          `design worktree ${design.path} is still on disk after removal`,
          base,
        );
      else if (!removeWorktree({ git, root: repoRoot, worktree }))
        result = blocked(
          "clean_snapshot_cleanup_failed",
          `${worktree} is still on disk after git worktree remove --force and prune`,
          base,
        );
    }
  }
  return result;
}

export function parseSnapshotArgs(argv, cwd = process.cwd()) {
  let root = cwd;
  let rev = "HEAD";
  let keep = false;
  let command = null;
  let args = [];
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--") {
      command = argv[index + 1] ?? null;
      args = argv.slice(index + 2);
      break;
    }
    if (argument === "--keep") {
      keep = true;
      continue;
    }
    if (argument === "--root" || argument === "--rev") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) return { problem: `${argument} needs a value` };
      index += 1;
      if (argument === "--root") root = resolve(value);
      else rev = value;
      continue;
    }
    return { problem: `unknown argument ${argument}` };
  }
  if (command === null || command.trim() === "")
    return {
      problem: "usage: node tools/verify-clean.mjs [--root <dir>] [--rev <rev>] [--keep] -- <command> [args...]",
    };
  return { root: resolve(root), rev, keep, command, args };
}

function deltaLines(delta) {
  if (delta === undefined || delta === null) return [];
  if (delta.entries.length === 0) return ["clean_snapshot_delta: none - source worktree matches HEAD"];
  return delta.entries.map((entry) => {
    const path = entry.from === undefined || entry.from === null ? entry.path : `${entry.from} -> ${entry.path}`;
    return `clean_snapshot_delta: [${entry.code}] ${path}`;
  });
}

function designLines(result) {
  const design = result.design;
  if (design === undefined || design === null) return [];
  return [
    `clean_snapshot_design: HEAD=${design.revision.slice(0, 12)} clean worktree measured; ` +
      `source dirty_paths=${design.dirtyPaths ?? "unreadable"} not measured`,
  ];
}

function deltaHeader(result) {
  if (result.delta === undefined) return [];
  const lines = [];
  const location = [
    result.root === undefined ? null : `root=${result.root}`,
    result.revision === undefined ? null : `HEAD=${result.revision.slice(0, 12)}`,
  ]
    .filter((entry) => entry !== null)
    .join(" ");
  lines.push(
    `clean_snapshot: ${location === "" ? "" : `${location} `}dirty_paths=${result.delta.dirtyPaths} ` +
      `(staged=${result.delta.staged}, unstaged=${result.delta.unstaged}, untracked=${result.delta.untracked})`,
  );
  lines.push(...deltaLines(result.delta));
  lines.push(...designLines(result));
  return lines;
}

function formatSnapshotStart(result) {
  const lines = deltaHeader(result);
  if (result.links > 0)
    lines.push(
      `clean_snapshot_dependencies: linked ${result.links} machine dependency tree(s) after proving the committed ` +
        "tree clean (not commit bytes)",
    );
  lines.push(
    `clean_snapshot: running \`${[result.command, ...result.args].join(" ")}\` in clean HEAD snapshot ` +
      result.revision.slice(0, 12),
  );
  return `${lines.join("\n")}\n`;
}

function formatCleanSnapshot(result, { startPrinted = false } = {}) {
  const lines = startPrinted ? [] : deltaHeader(result);
  if (result.status === "blocked") {
    lines.push(`clean_snapshot_blocked: ${result.code} - ${result.detail}`);
    lines.push("clean_snapshot: blocked - no clean HEAD verdict was taken");
    return `${lines.join("\n")}\n`;
  }
  const dirty = result.delta?.dirtyPaths ?? 0;
  lines.push(
    `clean_snapshot: ${result.status} exit=${result.exitCode}` +
      (result.ms === undefined ? "" : ` in ${result.ms}ms`) +
      `; measured HEAD ${result.revision.slice(0, 12)}; source dirty_paths=${dirty} not measured`,
  );
  if (result.kept === true) lines.push(`clean_snapshot_kept: ${result.worktree}`);
  return `${lines.join("\n")}\n`;
}

export function main(argv, { cwd = process.cwd(), out = process.stdout, err = process.stderr } = {}) {
  const options = parseSnapshotArgs(argv, cwd);
  if (options.problem !== undefined) {
    err.write(`${options.problem}\n`);
    return 2;
  }
  let started = false;
  const result = runCleanSnapshot({
    root: options.root,
    rev: options.rev,
    command: options.command,
    args: options.args,
    keep: options.keep,
    onSnapshotReady: (info) => {
      out.write(formatSnapshotStart(info));
      started = true;
    },
  });
  out.write(formatCleanSnapshot(result, { startPrinted: started }));
  return result.exitCode;
}

runWhenEntry(import.meta.url, main);
