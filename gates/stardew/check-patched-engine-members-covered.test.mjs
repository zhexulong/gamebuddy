// red-proof: inject  a production file that resolves an engine type outside the catalogue ->
//   `resolves File directly; every engine target belongs in HarmonyEngineTargetCatalog.cs`, exit 1; a catalogue whose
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
    "Probe.cs":
      'internal sealed class Probe { void Install() { _ = AccessTools.Method(typeof(File), "ReadAllText"); } }\n',
  });
  try {
    const { findings } = check(root);
    const expected = ["resolves File directly; every engine target belongs in HarmonyEngineTargetCatalog.cs"];
    assert.equal(findings.length, expected.length, `one lookup outside the table: ${JSON.stringify(findings)}`);
    assert.ok(findings[0].includes(expected[0]), findings[0]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a Mod whose only engine lookups live in the catalogue reads clean", () => {
  const root = fixture({
    "HarmonyEngineTargetCatalog.cs": `internal static class HarmonyEngineTargetCatalog { void Populate() { _ = new[] { ${CATALOGUE_ENTRY} }; } }\n`,
    "ModEntry.cs":
      "internal sealed partial class ModEntry { void Install() { _ = HarmonyEngineTargetCatalog.Resolve(HarmonyEngineTargetCatalog.ChatActivate); } }\n",
  });
  try {
    const { findings, members, examined } = check(root);
    assert.deepEqual(findings, []);
    assert.deepEqual(members, ["ChatBox.activate"]);
    assert.equal(examined.members, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a tree without the catalogue is a finding, because the seam this gate guards is gone", () => {
  const root = fixture({ "ModEntry.cs": "internal sealed partial class ModEntry { }\n" });
  try {
    const { findings, examined } = check(root);
    assert.equal(examined.members, 0);
    assert.ok(
      findings.some((finding) =>
        finding.includes("is absent: the engine-target seam this gate guards no longer exists"),
      ),
      JSON.stringify(findings),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a catalogue with no descriptors is a finding, because the contract test would examine nothing", () => {
  const root = fixture({ "HarmonyEngineTargetCatalog.cs": "internal static class HarmonyEngineTargetCatalog { }\n" });
  try {
    const { findings, examined } = check(root);
    assert.equal(examined.members, 0);
    assert.ok(
      findings.some((finding) => finding.includes("no target descriptors found")),
      JSON.stringify(findings),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("variable-target DeclaredMethod lookups and multiline catalogue descriptors are both included", () => {
  const root = fixture({
    "HarmonyEngineTargetCatalog.cs": [
      "internal static class HarmonyEngineTargetCatalog {",
      "  internal static TargetDescriptor[] All() => new TargetDescriptor[] {",
      "    new(",
      '      "lobby.line",',
      "      typeof(ChatBox),",
      '      "receiveChatMessage",',
      "      Array.Empty<Type>(),",
      '      "ContractTest"),',
      "  };",
      "}",
    ].join("\n"),
    "ModEntry.cs":
      'internal sealed partial class ModEntry { void Wire(Type candidate) { _ = AccessTools.DeclaredMethod(candidate, "receiveChatMessage"); } }\n',
  });
  try {
    const { findings, members } = check(root);
    assert.deepEqual(members, ["ChatBox.receiveChatMessage"]);
    assert.ok(
      findings.some((finding) => finding.includes("ModEntry.cs: resolves engine target via candidate directly")),
      `indirect candidate lookups must not bypass HarmonyEngineTargetCatalog: ${JSON.stringify(findings)}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a Mod-own prefix method resolved inside a Patch call is wiring, not an engine target", () => {
  const root = fixture({
    "HarmonyEngineTargetCatalog.cs": `internal static class HarmonyEngineTargetCatalog { void Populate() { _ = new[] { ${CATALOGUE_ENTRY} }; } }\n`,
    "PrefixProbe.cs": [
      "internal sealed class PrefixProbe {",
      '  void Install(Harmony harmony, System.Reflection.MethodInfo target) { _ = harmony.Patch(target, prefix: new HarmonyMethod(typeof(PrefixProbe).GetMethod("Before", System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.NonPublic)!)); }',
      "  private static bool Before() => true;",
      "}",
    ].join("\n"),
  });
  try {
    // The receiver of `GetMethod` here is `typeof(PrefixProbe)` - the gate's own prefix/postfix exemption. Read as the
    // enclosing `harmony.Patch(...)` call instead, the site becomes a finding whose "target expression" is the call text.
    const { findings } = check(root);
    assert.deepEqual(findings, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an engine type nested inside a Patch call is named by the type it resolves, not by the call around it", () => {
  const root = fixture({
    "HarmonyEngineTargetCatalog.cs": `internal static class HarmonyEngineTargetCatalog { void Populate() { _ = new[] { ${CATALOGUE_ENTRY} }; } }\n`,
    "NestedProbe.cs": [
      "internal sealed class NestedProbe {",
      '  void Install(Harmony harmony) { _ = harmony.Patch(typeof(Farmer).GetMethod("performPlayerEmote")); }',
      "}",
    ].join("\n"),
  });
  try {
    const { findings } = check(root);
    const expected = ["resolves Farmer directly; every engine target belongs in HarmonyEngineTargetCatalog.cs"];
    assert.equal(findings.length, expected.length, `one nested engine lookup: ${JSON.stringify(findings)}`);
    assert.ok(findings[0].includes(expected[0]), findings[0]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("direct Type.GetMethod/GetField/GetProperty lookups fail RED while JsonElement.GetProperty stays clean", () => {
  const root = fixture({
    "HarmonyEngineTargetCatalog.cs": `internal static class HarmonyEngineTargetCatalog { void Populate() { _ = new[] { ${CATALOGUE_ENTRY} }; } }\n`,
    "DirectReflection.cs": [
      "internal sealed class DirectReflection {",
      '  void Inspect(Type locationType, JsonElement root) { _ = typeof(Game1).GetProperty("player"); _ = locationType.GetMethod("getFish", Type.EmptyTypes); _ = root.GetProperty("id"); }',
      "}",
    ].join("\n"),
  });
  try {
    const { findings } = check(root);
    assert.ok(
      findings.some((finding) => finding.includes("DirectReflection.cs: resolves Game1 directly")),
      JSON.stringify(findings),
    );
    assert.ok(
      findings.some((finding) =>
        finding.includes("DirectReflection.cs: resolves engine target via locationType directly"),
      ),
      JSON.stringify(findings),
    );
    assert.deepEqual(
      findings.filter((finding) => finding.includes("root")),
      [],
      JSON.stringify(findings),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
