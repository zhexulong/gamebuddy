import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { summarizeDeliveryAccount } from "../../tools/lib/presentation-delivery-account.mjs";

const GATE = resolve(dirname(fileURLToPath(import.meta.url)), "check-presentation-delivery-account.mjs");

function runGate(runDir) {
  return spawnSync(process.execPath, [GATE, "--run-dir", runDir], { encoding: "utf8" });
}

function withBundle(bundle, run) {
  const root = mkdtempSync(join(tmpdir(), "delivery-account-gate-"));
  try {
    const file = join(root, "result.json");
    writeFileSync(file, JSON.stringify(bundle));
    return run(file);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("the entry point reconciles a bundle whose pieces and account agree", () => {
  const reconciled = summarizeDeliveryAccount({
    records: [{ textParts: 1, presented: 1, suppressed: {}, bubbles: 1, messages: { count: 1, ids: ["msg_a"] } }],
    bubblesProduced: 1,
  });
  withBundle({ presentation: { pieceCount: 1, deliveryAccount: reconciled } }, (file) => {
    const result = runGate(file);
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    assert.match(result.stdout, /delivery account reconciled/u);
    const report = JSON.parse(result.stdout.trim().split("\n").at(-1));
    assert.equal(report.gate, "presentation-delivery-account");
    assert.equal(report.status, "passed");
    assert.equal(report.examined, 1);
  });
});

test("the entry point refuses a bundle whose piece count disagrees with its account", () => {
  const reconciled = summarizeDeliveryAccount({
    records: [{ textParts: 1, presented: 1, suppressed: {}, bubbles: 1, messages: { count: 1, ids: ["msg_a"] } }],
    bubblesProduced: 1,
  });
  withBundle({ presentation: { pieceCount: 2, deliveryAccount: reconciled } }, (file) => {
    const result = runGate(file);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /delivery_account_pieces_produced_disagrees/u);
    const report = JSON.parse(result.stdout.trim().split("\n").at(-1));
    assert.equal(report.status, "failed");
  });
});
