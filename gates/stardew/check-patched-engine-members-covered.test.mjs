// red-proof: inject  a production file that resolves an engine type OUTSIDE the catalogue ->
//   `resolves ChatBox directly; every engine target belongs in HarmonyEngineTargetCatalog.cs`, exit 1; a catalogue whose
//   descriptors populate the table reads clean; a tree with no catalogue is a finding, and one whose descriptors are absent is
//   a finding too (a contract test over an empty table examines nothing)
//   (gates/stardew/check-patched-engine-members-covered.test.mjs).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { check } from "./check-patched-engine-members-covered.mjs";

const CATALOGUE_ENTRY =
  'new("chat.activate", typeof(ChatBox), "activate", Array.Empty<Type>(), "ARefusedDraftIsRestoredWhenThePlayerOpensTheBoxAgain"),';

function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), "gm-patched-"));
  const mod = join(root, "integrations", "stardew");
  mkdirSync(mod, { recursive: true });
  for (const [name, body] of Object.entries(files)) writeFileSync(join(mod, name), body);
  return root;
}

test("an engine lookup outside the catalogue is a second declaration of the same fact", () => {
  const root = fixture({
    "HarmonyEngineTargetCatalog.cs": `internal static class HarmonyEngineTargetCatalog { void Populate() { _ = new[] { ${CATALOGUE_ENTRY} }; } }\n`,
    "Probe.cs": "internal sealed class Probe { void Install() { _ = AccessTools.Method(typeof(File), \"ReadAllText\"); } }\n",
  });
  try {
    const { findings } = check(root);
    assert.equal(findings.length, 1, `one lookup outside the table: ${JSON.stringify(findings)}`);
    assert.ok(findings[0].includes("resolves File directly"), findings[0]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a Mod whose only engine lookups live in the catalogue reads clean", () => {
  const root = fixture({
    "HarmonyEngineTargetCatalog.cs": `internal static class HarmonyEngineTargetCatalog { void Populate() { _ = new[] { ${CATALOGUE_ENTRY} }; } }\n`,
    "ModEntry.cs": "internal sealed partial class ModEntry { void Install() { _ = HarmonyEngineTargetCatalog.Resolve(HarmonyEngineTargetCatalog.ChatActivate); } }\n",
  });
  try {
    const { findings, members } = check(root);
    assert.deepEqual(findings, []);
    assert.deepEqual(members, ["ChatBox.activate"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a tree without the catalogue is a finding, because the seam this gate guards is gone", () => {
  const root = fixture({ "ModEntry.cs": "internal sealed partial class ModEntry { }\n" });
  try {
    const { findings } = check(root);
    assert.ok(
      findings.some((finding) => finding.includes("is absent: the engine-target seam this gate guards no longer exists")),
      JSON.stringify(findings),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a catalogue with no descriptors is a finding, because the contract test would examine nothing", () => {
  const root = fixture({ "HarmonyEngineTargetCatalog.cs": "internal static class HarmonyEngineTargetCatalog { }\n" });
  try {
    const { findings } = check(root);
    assert.ok(
      findings.some((finding) => finding.includes("no target descriptors found")),
      JSON.stringify(findings),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
