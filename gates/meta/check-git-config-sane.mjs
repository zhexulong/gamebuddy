#!/usr/bin/env node
/**
 * GATE: THIS CHECKOUT'S GIT CONFIG MUST STILL DESCRIBE A CHECKOUT.
 *
 * <p>
 * THE DEFECT, MEASURED THREE TIMES IN ONE SESSION. `.git/config` had `core.worktree` pointing at a
 * `%TEMP%/index-tree-XXXX` directory, and `core.bare = true`, at the same time. Every command that needs a working tree
 * then answers `fatal: this operation must be run in a work tree`: `git status`, `git rev-parse --show-toplevel`,
 * `git diff`, `git commit`. Nobody is told why, nobody changed it deliberately, and the two keys are written by tooling
 * that stages an alternate index (a hook materialising a commit tree) rather than by a person.
 * </p>
 *
 * <p>
 * WHAT THIS CHECKS, AND WHY THESE TWO KEYS. `core.worktree` is a per-repository setting; a worktree checkout carries its
 * own in `.git/worktrees/<name>/config.worktree` and must never inherit one from the shared config. `core.bare` is
 * derived by git from the layout - a directory with a `.git` child is not bare - so a literal `true` there is always a
 * leftover, never a legitimate reading. Both are cheap to read and both break every git command, which is why this gate
 * exists instead of a sentence in a runbook.
 * </p>
 *
 * <p>
 * WHAT IT IS NOT. It does not police remotes, hooks or user identity: those have legitimate values this gate cannot
 * judge, and a check that guesses will be turned off. Only the two keys whose wrong value has no working reading.
 * </p>
 *
 * red-proof: inject  `--self-check` runs the same reporter over two synthetic readings that are exactly the two states
 * this repository was left in: a shared config pinning `core.worktree` at `%TEMP%/index-tree-XXXX`, and a literal
 * `core.bare=true` in a checkout. It prints `git_config_keys examined 4 · findings 2` and names both codes, while the
 * healthy and the absent readings stay clean - so the assertion `examined 4 · findings 2` fails the moment either rule
 * stops firing. gates/meta/check-git-config-sane.test.mjs holds that falsifier.
 */
export const gateDeclaration = {
  id: "check-git-config-sane",
  domain: "meta",
  tier: "l2",
  kind: "contract",
};

import { execFileSync } from "node:child_process";

const KEYS = Object.freeze(["core.worktree", "core.bare"]);

/** The finding each key produces, so a check's status is derived from the same table the prose is. */
const CODE_BY_KEY = Object.freeze({
  "core.worktree": "core_worktree_pinned_in_shared_config",
  "core.bare": "core_bare_true_in_a_checkout",
});

const FIX_BY_CODE = Object.freeze({
  core_worktree_pinned_in_shared_config:
    "      a worktree carries its own binding in .git/worktrees/<name>/config.worktree; the shared value makes every\n" +
    "      git command answer 'this operation must be run in a work tree'\n" +
    "      fix: git config --unset-all core.worktree\n",
  core_bare_true_in_a_checkout:
    "      a directory with a .git child is not bare; git derives this and a literal true is a leftover\n" +
    "      fix: git config core.bare false\n",
});

const read = (key, cwd) => {
  try {
    return execFileSync("git", ["config", "--get-all", key], { cwd, encoding: "utf8" }).trim();
  } catch {
    return "";
  }
};

const describe = (cwd) => ({
  cwd,
  worktree: read("core.worktree", cwd),
  bare: read("core.bare", cwd),
});

/** Why this reading is wrong, or null when it is a normal checkout. */
const violation = (reading) => {
  if (reading.bare === "true") return CODE_BY_KEY["core.bare"];
  if (reading.worktree.length > 0) return CODE_BY_KEY["core.worktree"];
  return null;
};

const report = (readings) => {
  const findings = readings
    .map((reading) => ({ reading, code: violation(reading) }))
    .filter((entry) => entry.code !== null);
  process.stdout.write(`git_config_keys examined ${String(readings.length)} · findings ${String(findings.length)}\n`);
  for (const finding of findings) {
    process.stdout.write(
      `  ✖ ${String(finding.code)} · ${finding.reading.cwd} · core.worktree=${JSON.stringify(finding.reading.worktree)} core.bare=${JSON.stringify(finding.reading.bare)}\n`,
    );
    process.stdout.write(FIX_BY_CODE[finding.code] ?? "");
  }
  const checks = KEYS.map((key) =>
    Object.freeze({
      id: key === "core.worktree" ? "core_worktree" : "core_bare",
      status: findings.some((finding) => finding.code === CODE_BY_KEY[key]) ? "failed" : "passed",
    }),
  );
  process.stdout.write(
    `${JSON.stringify({
      gate: "git-config-sane",
      status: findings.length === 0 ? "passed" : "failed",
      checks,
      population: Object.freeze({ examined: readings.length, findings: findings.length }),
    })}\n`,
  );
  return Object.freeze({ examined: readings.length, findings: findings.length, codes: findings.map((f) => f.code) });
};

const selfCheck = () => {
  // RED FIRST, ON THE SHAPE THAT ACTUALLY BIT: a pinned worktree and a literal bare=true, then the two healthy readings.
  const cases = [
    { cwd: "fixture:pinned", worktree: "C:/Users/long/AppData/Local/Temp/index-tree-oD0Utc", bare: "false" },
    { cwd: "fixture:bare", worktree: "", bare: "true" },
    { cwd: "fixture:normal", worktree: "", bare: "false" },
    { cwd: "fixture:unset", worktree: "", bare: "" },
  ];
  const result = report(cases);
  if (result.findings !== 2) {
    process.stderr.write(
      `self-check: expected 2 findings over the two broken readings, got ${String(result.findings)}\n`,
    );
    process.exit(1);
  }
  return 0;
};

if (process.argv.includes("--self-check")) process.exit(selfCheck());

const result = report([describe(process.cwd())]);
if (result.findings > 0) process.exit(1);
