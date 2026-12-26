import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, rmSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

const PRUNABLE_DIRS = Object.freeze(["root", "artifact", "browser-profile"]);
const KEPT_DIRS = Object.freeze(["logs", "state"]);

function isInside(parent, candidate) {
  const rel = relative(parent, candidate);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function isRegularDirectory(path) {
  try {
    const stat = lstatSync(path);
    return stat.isDirectory() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

function nonEmptyFile(path) {
  try {
    const stat = statSync(path);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

function runGit(repoRoot, args) {
  return spawnSync("git", args, {
    cwd: repoRoot,
    encoding: "utf8",
    windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
}

/**
 * Safely prunes bulky disposable staging directories after a clean, passing full run.
 * Keeps `out/` (screenshots + README.txt + REPORT.txt) and `out.stage/{logs,state}`.
 * Refuses to delete anything on any failed guard check.
 */
export function prunePassedStage({
  repoRoot,
  outRoot,
  stageRoot,
  expectedCommit,
  keepStage = false,
  git = runGit,
  removeWorktree = true,
} = {}) {
  if (keepStage)
    return Object.freeze({ status: "skipped", reason: "keep_stage_flag", removed: [], kept: [...KEPT_DIRS] });
  if (!outRoot || !stageRoot || !expectedCommit) {
    return Object.freeze({ status: "refused", reason: "missing_required_paths", removed: [], kept: [...KEPT_DIRS] });
  }
  const resolvedOut = resolve(outRoot);
  const resolvedStage = resolve(stageRoot);
  const resolvedRepo = resolve(repoRoot);
  if (resolvedStage === resolvedRepo || isInside(resolvedStage, resolvedRepo) || !isRegularDirectory(resolvedStage)) {
    return Object.freeze({ status: "refused", reason: "unsafe_stage_root", removed: [], kept: [...KEPT_DIRS] });
  }
  if (!nonEmptyFile(join(resolvedOut, "README.txt")) || !nonEmptyFile(join(resolvedOut, "REPORT.txt"))) {
    return Object.freeze({ status: "refused", reason: "report_artifacts_missing", removed: [], kept: [...KEPT_DIRS] });
  }

  const removed = [];
  const worktreePath = join(resolvedStage, "worktree");
  if (removeWorktree && existsSync(worktreePath)) {
    if (!isInside(resolvedStage, resolve(worktreePath)) || !isRegularDirectory(worktreePath)) {
      return Object.freeze({ status: "refused", reason: "unsafe_worktree_path", removed, kept: [...KEPT_DIRS] });
    }
    const headResult = git(worktreePath, ["rev-parse", "HEAD"]);
    const branchResult = git(worktreePath, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
    const statusResult = git(worktreePath, ["status", "--porcelain"]);
    if (headResult.status !== 0 || headResult.stdout.trim() !== expectedCommit) {
      return Object.freeze({ status: "refused", reason: "worktree_commit_mismatch", removed, kept: [...KEPT_DIRS] });
    }
    if (branchResult.status === 0) {
      return Object.freeze({ status: "refused", reason: "worktree_not_detached", removed, kept: [...KEPT_DIRS] });
    }
    if (statusResult.status !== 0 || statusResult.stdout.trim().length > 0) {
      return Object.freeze({ status: "refused", reason: "worktree_dirty", removed, kept: [...KEPT_DIRS] });
    }
    let removeResult = git(resolvedRepo, ["worktree", "remove", worktreePath]);
    if (
      removeResult.status !== 0 &&
      /containing submodules/i.test(`${removeResult.stderr ?? ""}${removeResult.stdout ?? ""}`)
    ) {
      const subResult = git(worktreePath, ["submodule", "foreach", "--recursive", "git", "status", "--porcelain"]);
      if (
        subResult.status === 0 &&
        subResult.stdout.split(/\r?\n/).every((line) => line.trim() === "" || line.startsWith("Entering "))
      ) {
        removeResult = git(resolvedRepo, ["worktree", "remove", "--force", worktreePath]);
      } else {
        return Object.freeze({ status: "refused", reason: "submodule_dirty", removed, kept: [...KEPT_DIRS] });
      }
    }
    if (removeResult.status !== 0) {
      return Object.freeze({ status: "refused", reason: "worktree_remove_failed", removed, kept: [...KEPT_DIRS] });
    }
    removed.push("worktree");
  }

  for (const name of PRUNABLE_DIRS) {
    const target = join(resolvedStage, name);
    if (!existsSync(target)) continue;
    if (!isInside(resolvedStage, resolve(target)) || !isRegularDirectory(target)) {
      return Object.freeze({ status: "refused", reason: `unsafe_subdir_${name}`, removed, kept: [...KEPT_DIRS] });
    }
    rmSync(target, { recursive: true, force: false });
    removed.push(name);
  }

  return Object.freeze({ status: "pruned", reason: "clean_passed_run", removed, kept: [...KEPT_DIRS] });
}
