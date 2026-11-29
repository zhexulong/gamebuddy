// red-proof: inject (1) adding a new `partial class ModEntry` file -> `modentry_partial_added`; (2) removing a baselined partial -> `stale_modentry_partial_baseline`; (3) empty tree -> exit 2 (`blocked`).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { evaluateModEntryPartialGrowth } from "./check-stardew-modentry-partial-growth.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const GATE_CLI = join(REPO, "gates", "stardew", "check-stardew-modentry-partial-growth.mjs");

test("check-stardew-modentry-partial-growth passes on repository tree", () => {
  const result = evaluateModEntryPartialGrowth(REPO, { useBaseline: true });
  assert.equal(result.status, "passed", JSON.stringify(result));
  assert.ok(result.examined > 0);
  // THE COUNT IS COMPARED WITH ITS OWN AUTHORITY, not with a literal: a hard-coded number has to be edited on every
  // legitimate roster change, which makes "the roster grew" indistinguishable from "somebody updated the test" - and it
  // is exactly how this suite went red when the roster gained `ModEntry.BodyProgramHandlers.cs`. What the gate claims is
  // that every declaration is listed and every listed path exists, so that is what is asserted.
  assert.equal(result.partials.length, result.baselineCount, "every declaration must be listed, and nothing else");
  assert.ok(result.baselineCount > 0, "the roster is read rather than empty");
});

test("red proof: adding a new partial class ModEntry file fails by name", () => {
  const root = mkdtempSync(join(tmpdir(), "modentry-partial-add-"));
  try {
    const stardew = join(root, "integrations", "stardew");
    mkdirSync(join(root, "tools"), { recursive: true });
    mkdirSync(stardew, { recursive: true });
    writeFileSync(join(stardew, "ModEntry.cs"), "public sealed partial class ModEntry {}");
    writeFileSync(join(stardew, "ModEntry.Fixtures.Injected.cs"), "public sealed partial class ModEntry {}");
    writeFileSync(
      join(root, "tools", "stardew-modentry-partials-baseline.json"),
      JSON.stringify({ partials: ["integrations/stardew/ModEntry.cs"] }),
    );
    const result = evaluateModEntryPartialGrowth(root, { useBaseline: true });
    assert.equal(result.status, "failed");
    assert.deepEqual(result.addedPartials, ["integrations/stardew/ModEntry.Fixtures.Injected.cs"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("red proof: removing a baselined partial fails stale_modentry_partial_baseline", () => {
  const root = mkdtempSync(join(tmpdir(), "modentry-partial-stale-"));
  try {
    const stardew = join(root, "integrations", "stardew");
    mkdirSync(join(root, "tools"), { recursive: true });
    mkdirSync(stardew, { recursive: true });
    writeFileSync(join(stardew, "ModEntry.cs"), "public sealed partial class ModEntry {}");
    writeFileSync(
      join(root, "tools", "stardew-modentry-partials-baseline.json"),
      JSON.stringify({ partials: ["integrations/stardew/ModEntry.cs", "integrations/stardew/ModEntry.Gone.cs"] }),
    );
    const result = evaluateModEntryPartialGrowth(root, { useBaseline: true });
    assert.equal(result.status, "failed");
    assert.deepEqual(result.staleBaseline, ["integrations/stardew/ModEntry.Gone.cs"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("zero population exits 2 rather than passing vacuously", () => {
  const root = mkdtempSync(join(tmpdir(), "modentry-partial-empty-"));
  try {
    const run = spawnSync(process.execPath, [GATE_CLI, "--root", root], { encoding: "utf8" });
    assert.equal(run.status, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
