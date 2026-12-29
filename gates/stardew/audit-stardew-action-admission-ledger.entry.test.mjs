import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const GATE = resolve(dirname(fileURLToPath(import.meta.url)), "audit-stardew-action-admission-ledger.mjs");

function git(cwd, ...args) {
  return execFileSync("git", ["-c", "user.name=Ledger Test", "-c", "user.email=ledger@example.invalid", ...args], {
    cwd,
    encoding: "utf8",
  });
}

function withModSource(run) {
  const root = mkdtempSync(join(tmpdir(), "action-admission-ledger-"));
  try {
    mkdirSync(join(root, "integrations", "stardew"), { recursive: true });
    writeFileSync(
      join(root, "integrations", "stardew", "farmhandexecutioncontroller.cs"),
      "public LocalExecutionReceipt RequestSomething() { this.revision++; Guid.NewGuid(); }\n",
    );
    git(root, "init", "--quiet");
    git(root, "add", "integrations");
    git(root, "commit", "--quiet", "-m", "fixture");
    return run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("the audit reports the derived ledger rows for a revision", () => {
  withModSource((cwd) => {
    const result = spawnSync(process.execPath, [GATE, "--rev", "HEAD"], { cwd, encoding: "utf8" });
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    const report = JSON.parse(result.stdout);
    assert.equal(report.rev, "HEAD");
    assert.equal(report.fileCount, 1);
    assert.equal(report.examined, 12);
    assert.equal(report.ledgerRows.requestHandlers, 1);
    assert.equal(report.ledgerRows.revisionIncrements, 1);
  });
});

test("--check fails with the ledger drift named when the source disagrees", () => {
  withModSource((cwd) => {
    const result = spawnSync(process.execPath, [GATE, "--rev", "HEAD", "--check"], { cwd, encoding: "utf8" });
    assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
    assert.match(result.stderr, /ledger drift:/u);
    assert.match(result.stderr, /requestHandlers: document says 42, source has 1/u);
  });
});
