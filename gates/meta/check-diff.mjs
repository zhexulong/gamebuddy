// Whitespace-error check: `git diff --check` over the index against HEAD, so a commit cannot land trailing
// whitespace or a conflict marker that no reviewer reads.
//
// red-proof: inject  a tracked file edited to end `beta` with three trailing spaces ->
//                    `proof.txt:1: trailing whitespace.` then `+beta`, exit 1; the committed tree prints
//                    `git_diff_check_passed`, exit 0 (gates/meta/check-diff.mjs)

export const gateDeclaration = {
  id: "check-diff",
  domain: "meta",
  tier: "l2",
  kind: "contract",
};

import { execFileSync } from "node:child_process";

const GIT_DIFF = Object.freeze({ encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true });

// The population this rule can fail is the paths the diff touches: a clean tree has none, and the count says so
// instead of printing the same `passed` a truncated diff prints.
const changed = execFileSync("git", ["diff", "--name-only", "--no-ext-diff", "HEAD"], GIT_DIFF)
  .split("\n")
  .filter((line) => line.length > 0).length;
process.stdout.write(`files examined ${changed}\n`);

try {
  execFileSync("git", ["diff", "--check", "--no-ext-diff", "HEAD"], GIT_DIFF);
  process.stdout.write("git_diff_check_passed\n");
} catch (error) {
  const output = `${error.stdout ?? ""}${error.stderr ?? ""}`;
  process.stderr.write(output || "git_diff_check_failed\n");
  process.exitCode = 1;
}
