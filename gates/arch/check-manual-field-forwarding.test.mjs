// red-proof: inject (1) dropping `windowMode` from `coordinator.updatePlayerSettings` -> `typed_forwarding_field_dropped:...windowMode`; (2) dropping `windowMode` from `writeMergingForeignKeys` -> `serialization_field_dropped:...windowMode`; (3) dropping `WindowMode` from composer `aiClientConfig` -> `serialization_field_dropped:...WindowMode`; (4) empty tree -> exit 2 (`blocked`).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { evaluateManualFieldForwarding } from "./check-manual-field-forwarding.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const GATE_CLI = join(REPO, "gates", "arch", "check-manual-field-forwarding.mjs");

function createTempHostTree(label) {
  const root = mkdtempSync(join(tmpdir(), `manual-forwarding-${label}-`));
  mkdirSync(join(root, "host"), { recursive: true });
  cpSync(join(REPO, "host", "tsconfig.json"), join(root, "host", "tsconfig.json"));
  cpSync(join(REPO, "host", "package.json"), join(root, "host", "package.json"));
  cpSync(join(REPO, "host", "src"), join(root, "host", "src"), {
    recursive: true,
    filter: (src) => !src.endsWith(".test.ts") && !src.includes("test-support") && !src.includes("test-fixtures"),
  });
  return root;
}

test("manual field forwarding gate passes on repository tree", () => {
  const result = evaluateManualFieldForwarding(REPO);
  assert.equal(result.status, "passed", JSON.stringify(result.findings));
  assert.ok(result.sitesExamined > 0);
});

test("red proof: dropping windowMode in coordinator.updatePlayerSettings triggers typed_forwarding_field_dropped", () => {
  const root = createTempHostTree("coordinator-drop");
  try {
    const file = join(root, "host", "src", "stardew-production-lifecycle-coordinator.internal.ts");
    const original = readFileSync(file, "utf8");
    const mutated = original.replace(
      "        ...(command.windowMode === undefined ? {} : { windowMode: command.windowMode }),",
      "",
    );
    assert.notEqual(mutated, original);
    writeFileSync(file, mutated, "utf8");
    const result = evaluateManualFieldForwarding(root);
    assert.equal(result.status, "failed");
    assert.ok(
      result.findings.some((f) => f.code === "typed_forwarding_field_dropped" && f.detail.includes("windowMode")),
      JSON.stringify(result.findings),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("red proof: dropping windowMode in writeMergingForeignKeys triggers serialization_field_dropped", () => {
  const root = createTempHostTree("store-write-drop");
  try {
    const file = join(root, "host", "src", "games", "stardew", "stardew-player-settings.ts");
    const original = readFileSync(file, "utf8");
    const mutated = original.replace(
      "      ...(next.windowMode === undefined ? {} : { windowMode: next.windowMode }),",
      "",
    );
    assert.notEqual(mutated, original);
    writeFileSync(file, mutated, "utf8");
    const result = evaluateManualFieldForwarding(root);
    assert.equal(result.status, "failed");
    assert.ok(
      result.findings.some((f) => f.code === "serialization_field_dropped" && f.detail.includes("windowMode")),
      JSON.stringify(result.findings),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("red proof: dropping WindowMode from composer aiClientConfig triggers serialization_field_dropped", () => {
  const root = createTempHostTree("composer-drop");
  try {
    const file = join(
      root,
      "host",
      "src",
      "games",
      "stardew",
      "lifecycle",
      "stardew-private-bootstrap-composer.core.internal.ts",
    );
    const original = readFileSync(file, "utf8");
    const mutated = original
      .replace("          WindowMode: actionPolicy.WindowMode,\r\n", "")
      .replace("          WindowMode: actionPolicy.WindowMode,\n", "");
    assert.notEqual(mutated, original);
    writeFileSync(file, mutated, "utf8");
    const result = evaluateManualFieldForwarding(root);
    assert.equal(result.status, "failed");
    assert.ok(
      result.findings.some((f) => f.code === "serialization_field_dropped" && f.detail.includes("WindowMode")),
      JSON.stringify(result.findings),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("zero population exits 2 rather than passing vacuously", () => {
  const root = mkdtempSync(join(tmpdir(), "manual-forwarding-empty-"));
  try {
    const run = spawnSync(process.execPath, [GATE_CLI, "--root", root], { encoding: "utf8" });
    assert.equal(run.status, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
