// red-proof: inject  the real population file `gates/directories.mjs` restored to CRLF in this worktree ->
//   `✖ worktree_crlf:gates/directories.mjs:36:declared_by:* text=auto eol=lf`, `findings 1`, exit 1; back at LF ->
//   `findings 0`, exit 0. The same two readings are driven below in a `git init` fixture, where the CRLF bytes and the
//   LF-only `.cmd` exemption are written by the test: `worktree_crlf:drifted.txt:3:declared_by:* text=auto eol=lf` and
//   `worktree_lf_where_crlf_declared:tool.cmd:0:declared_by:*.cmd text eol=crlf`.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  checkWorktreeLineEndings,
  countCrlfPairs,
  describeFinding,
  parseAttributeRules,
  patternMatches,
  populationOf,
  renderFindings,
  resolveDeclaration,
} from "./check-worktree-line-endings.mjs";

const GATE = fileURLToPath(new URL("./check-worktree-line-endings.mjs", import.meta.url));
const DECLARATION = ".gitattributes";

/** A temp checkout: a directory, a declaration written into it, and (unless the case is about a missing file) `git add`. */
function fixture({ attributes = `${"*"} text=auto eol=lf\n*.cmd text eol=crlf\n`, files, track = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "gamebuddy-line-endings-"));
  if (attributes !== null) writeFileSync(join(root, DECLARATION), attributes);
  for (const [path, content] of Object.entries(files ?? {})) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  if (track) {
    execFileSync("git", ["init", "--quiet"], { cwd: root, stdio: "ignore", windowsHide: true });
    execFileSync("git", ["add", "-A"], { cwd: root, stdio: "ignore", windowsHide: true });
  }
  return root;
}

/** The gate's own entry point, so the exit code is measured rather than restated. */
function runGateCli(root) {
  try {
    const stdout = execFileSync(process.execPath, [GATE, "--root", root], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    return { status: 0, stdout };
  } catch (error) {
    return { status: error.status, stdout: String(error.stdout ?? "") };
  }
}

const declarationOf = () => readFileSync(new URL(`../../${DECLARATION}`, import.meta.url), "utf8");

test("the declaration reaches every path, by git's own two pattern shapes and its last-match-wins order", () => {
  const rules = parseAttributeRules(declarationOf());
  const bridged = resolveDeclaration(rules, "host/src/extensions/stardew/bridge/protocol.ts");
  assert.equal(populationOf(bridged), "lf");
  assert.equal(bridged.eolDeclaredBy, `${"*"} text=auto eol=lf`);
  const batch = resolveDeclaration(rules, "tools/sandbox/sandbox-verify.cmd");
  assert.equal(populationOf(batch), "crlf");
  assert.equal(batch.eolDeclaredBy, "*.cmd text eol=crlf");
  assert.equal(populationOf(resolveDeclaration(rules, "a/b/c.bat")), "crlf");
  // `binary` is `-text -diff -merge`: a `.png` holds no line ending this gate can judge, and the NUL probe never runs.
  assert.equal(populationOf(resolveDeclaration(rules, "assets/tavern/pack.png")), "not_normalized");

  assert.equal(patternMatches("*.cmd", "tools/sandbox/sandbox-verify.cmd"), true);
  assert.equal(patternMatches(`${"*"}`, "any/depth/at/all.txt"), true);
  assert.equal(patternMatches("tools/fixtures/**", "tools/fixtures/a/b.json"), true);
  assert.equal(patternMatches("docs/*.md", "docs/a/b.md"), false);
  assert.equal(patternMatches("*.cmd", "x/bat"), false);

  // The order is the resolution: a later rule's `eol` replaces an earlier one's, per path.
  const layered = parseAttributeRules(`${"*"} text=auto eol=lf\n*.ps1 text eol=crlf\ntools/** text eol=lf\n`);
  assert.equal(resolveDeclaration(layered, "tools/run.ps1").eolDeclaredBy, "tools/** text eol=lf");
  assert.equal(resolveDeclaration(layered, "scripts/run.ps1").eolDeclaredBy, "*.ps1 text eol=crlf");
});

test("a CRLF file in the eol=lf population and an LF-only exemption are both named, with count and declaration", () => {
  const root = fixture({
    attributes: `${"*"} text=auto eol=lf\n*.cmd text eol=crlf\n*.png binary\n`,
    files: {
      "clean.txt": "one\ntwo\n",
      "deep/nested/dir/notes.txt": "spread\nover\nlines\n",
      "drifted.txt": "one\r\ntwo\r\nthree\r\n",
      "tool.cmd": "echo hi\n",
      // A binary asset that carries CRLF bytes and a NUL: skipped as binary rather than judged as drifted text.
      "icon.png": Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0d, 0x0a, 0x1a]),
    },
  });
  try {
    const report = checkWorktreeLineEndings({ root });
    assert.equal(report.status, "failed");
    // The declaration is a tracked text file under its own `* text=auto eol=lf` rule, so it is a population member too:
    // five files read, four of them `eol=lf`, one exemption, and the `.png` never reaches the byte reading.
    assert.equal(report.examined, 5);
    assert.equal(report.inLf, 4);
    assert.equal(report.inCrlf, 1);
    assert.equal(report.skippedBinary, 0);
    assert.deepEqual(report.findings, [
      { code: "worktree_crlf", path: "drifted.txt", pairs: 3, declared: `${"*"} text=auto eol=lf` },
      { code: "worktree_lf_where_crlf_declared", path: "tool.cmd", pairs: 0, declared: "*.cmd text eol=crlf" },
    ]);
    assert.deepEqual(renderFindings(report), [
      "✖ worktree_crlf:drifted.txt:3:declared_by:* text=auto eol=lf",
      "✖ worktree_lf_where_crlf_declared:tool.cmd:0:declared_by:*.cmd text eol=crlf",
    ]);
    assert.equal(runGateCli(root).status, 1);

    // Both directions fixed, and the same reading is green: the gate is not a report it prints either way.
    writeFileSync(join(root, "drifted.txt"), "one\ntwo\nthree\n");
    writeFileSync(join(root, "tool.cmd"), "echo hi\r\n");
    const green = runGateCli(root);
    assert.equal(green.status, 0);
    assert.match(green.stdout, /examined 5 file\(s\) · findings 0/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a declaration-then-bytes pair that was skipped as binary is counted, never silently dropped", () => {
  const root = fixture({
    attributes: `${"*"} text=auto eol=lf\n`,
    files: {
      "real.txt": "lf\n",
      // Declared text by `*`, and binary in fact: the population holds it and the skip is the reading.
      "fixture.dll": Buffer.from([0x4d, 0x5a, 0x00, 0x0d, 0x0a]),
    },
  });
  try {
    const report = checkWorktreeLineEndings({ root });
    assert.deepEqual(report, {
      status: "passed",
      code: null,
      detail: null,
      files: 3,
      examined: 3,
      inLf: 2,
      inCrlf: 0,
      skippedBinary: 1,
      skippedDirectory: 0,
      skippedMissing: 0,
      findings: [],
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a reading that measured nothing is blocked with its own code, never passed", () => {
  const noRule = fixture({ attributes: "# nothing to normalise\n", files: { "notes.txt": "text\n" }, track: false });
  const noFile = fixture({ attributes: "*.md text eol=lf\n", files: { "notes.txt": "text\n" } });
  const noDeclaration = fixture({ attributes: null, files: { "notes.txt": "text\n" }, track: false });
  try {
    assert.deepEqual(
      [checkWorktreeLineEndings({ root: noRule }).code, checkWorktreeLineEndings({ root: noFile }).code],
      ["no_eol_lf_rule", "no_file_in_population"],
    );
    assert.equal(checkWorktreeLineEndings({ root: noDeclaration }).code, "gitattributes_unreadable");
    assert.equal(runGateCli(noFile).status, 2);
    assert.match(runGateCli(noFile).stdout, /worktree_line_endings_blocked:no_file_in_population/u);
  } finally {
    for (const root of [noRule, noFile, noDeclaration]) rmSync(root, { recursive: true, force: true });
  }
});

test("the repository's own worktree is the population, and this commit holds the property", () => {
  const report = checkWorktreeLineEndings();
  assert.equal(report.status, "passed");
  // The numbers that make `passed` a measurement: the index's file list, the `eol=lf` half of it, and at least one live
  // `eol=crlf` exemption - the `.cmd` the declaration exists for.
  assert.ok(report.files > 4000, `tracked files: ${String(report.files)}`);
  assert.ok(report.inLf > 4000, `eol=lf population: ${String(report.inLf)}`);
  assert.ok(report.inCrlf >= 1, `eol=crlf exemptions: ${String(report.inCrlf)}`);
  assert.deepEqual(report.findings, []);
});

test("the byte reading counts CRLF pairs and nothing else", () => {
  assert.equal(countCrlfPairs(Buffer.from("a\r\nb\r\n")), 2);
  assert.equal(countCrlfPairs(Buffer.from("a\nb\n")), 0);
  assert.equal(countCrlfPairs(Buffer.from("a\rb")), 0);
  assert.equal(countCrlfPairs(Buffer.from("trailing\r")), 0);
  assert.equal(
    describeFinding({ code: "worktree_crlf", path: "a.ts", pairs: 4117, declared: `${"*"} text=auto eol=lf` }),
    "worktree_crlf:a.ts:4117:declared_by:* text=auto eol=lf",
  );
});
