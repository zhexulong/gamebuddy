// red-proof: fixture a skipped test with no reason -> `ts-test-skip-without-a-reason`; a focused test -> `ts-test-focus-marker`; a `.ts` suffix in a relative import -> `ts-test-relative-ts-import`; each beside a correct file that stays clean
// proven to hit the pattern it claims and to leave a correct file alone. The tree itself is scanned last, which is the
// assertion that none of these rules fires on code that is already right.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CONFIG = join(REPO, "sgconfig.yml");

/** The CLI this workspace installed; a platform without it reports `not measured` rather than a green scan. */
function astGrepBinary() {
  const name = process.platform === "win32" ? "ast-grep.exe" : "ast-grep";
  const path = join(REPO, "node_modules", "@ast-grep", "cli", name);
  return existsSync(path) ? path : null;
}

const BINARY = astGrepBinary();

function scan(targets, cwd = REPO) {
  return spawnSync(BINARY, ["scan", "--config", CONFIG, ...targets], { cwd, encoding: "utf8" });
}

function withFixture(label, files, run) {
  const root = mkdtempSync(join(tmpdir(), `ast-grep-${label}-`));
  try {
    for (const [rel, text] of Object.entries(files)) {
      const dest = join(root, rel);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, text);
    }
    return run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function ruleIdsIn(stdout) {
  return [...stdout.matchAll(/error\[([a-z0-9-]+)\]/gu)].map((match) => match[1]);
}

test("the ast-grep CLI is installed, or these rules were never scanned", (t) => {
  if (BINARY === null) {
    t.diagnostic("not measured: @ast-grep/cli is absent from this workspace, so no rule was exercised");
    assert.fail("ast-grep binary missing: pnpm install must provide node_modules/@ast-grep/cli");
  }
  assert.ok(existsSync(CONFIG), "sgconfig.yml names the rule directory");
});

test("a skipped test with no reason is red, and a skipped test with one is not", () => {
  const bad = withFixture(
    "skip-bad",
    { "bad.test.ts": 'import test from "node:test";\ntest.skip(() => {});\n' },
    (root) => scan(["bad.test.ts"], root),
  );
  assert.equal(bad.status, 1, bad.stdout + bad.stderr);
  assert.deepEqual(ruleIdsIn(bad.stdout), ["ts-test-skip-without-a-reason"]);

  const good = withFixture(
    "skip-good",
    { "good.test.ts": 'import test from "node:test";\ntest.skip("needs the game folder", () => {});\n' },
    (root) => scan(["good.test.ts"], root),
  );
  assert.equal(good.status, 0, good.stdout + good.stderr);
});

test("a focused test is red by name", () => {
  const run = withFixture(
    "focus",
    { "focus.test.ts": 'import test from "node:test";\ntest.only("one", () => {});\n' },
    (root) => scan(["focus.test.ts"], root),
  );
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.deepEqual(ruleIdsIn(run.stdout), ["ts-test-focus-marker"]);
});

test("a .ts suffix in a test's relative import is red, and the resolver's own spelling is not", () => {
  const bad = withFixture("ts-suffix", { "bad.test.ts": 'import { thing } from "./thing.ts";\n' }, (root) =>
    scan(["bad.test.ts"], root),
  );
  assert.equal(bad.status, 1, bad.stdout + bad.stderr);
  assert.deepEqual(ruleIdsIn(bad.stdout), ["ts-test-relative-ts-import"]);

  const good = withFixture("js-suffix", { "good.test.ts": 'import { thing } from "./thing.js";\n' }, (root) =>
    scan(["good.test.ts"], root),
  );
  assert.equal(good.status, 0, good.stdout + good.stderr);
});

test("the repository's own scanned trees are clean under every declared rule", () => {
  const run = scan(["dialogue-web/src", "host/src"]);
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
});
