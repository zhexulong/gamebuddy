import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

// THE FALSIFIER IS THE SHAPE THAT ACTUALLY BIT, injected: a shared config that pins core.worktree at an alternate index
// directory, and a literal core.bare=true in a checkout. Both make every git command answer "must be run in a work tree",
// and neither has a working reading - which is why they are the two keys this gate reads and nothing else.
const gate = fileURLToPath(new URL("./check-git-config-sane.mjs", import.meta.url));

const runSelfCheck = () =>
  execFileSync(process.execPath, [gate, "--self-check"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

test("the gate reports one finding per broken reading, and the two healthy readings stay clean", () => {
  const output = runSelfCheck();
  assert.match(output, /git_config_keys examined 4 · findings 2/u);
  assert.match(output, /core_worktree_pinned_in_shared_config/u);
  assert.match(output, /core_bare_true_in_a_checkout/u);
  // The unset and the healthy checkout must NOT be reported: a value that is absent is not a defect, and a gate that
  // reddens on it would be turned off before it caught anything.
  const clean = output
    .split("\n")
    .filter((line) => line.includes("✖") && (line.includes("fixture:normal") || line.includes("fixture:unset")));
  assert.deepEqual(clean, [], "the healthy readings were reported");
});

test("the fix it prints is the command that clears it, not a description of the problem", () => {
  const output = runSelfCheck();
  assert.match(output, /fix: git config --unset-all core\.worktree/u);
  assert.match(output, /fix: git config core\.bare false/u);
});
