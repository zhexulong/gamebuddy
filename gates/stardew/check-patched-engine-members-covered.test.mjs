// red-proof: inject  a Mod that patches an engine member no test names -> `patches Game1.activate, which no test names`,
//   exit 1; the same patch with a test naming the member reads clean; a tree that patches nothing is blocked rather than
//   green (gates/stardew/check-patched-engine-members-covered.test.mjs).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { check } from "./check-patched-engine-members-covered.mjs";

function fixture(production, tests) {
  const root = mkdtempSync(join(tmpdir(), "gm-patched-"));
  const mod = join(root, "integrations", "stardew");
  const testDirectory = join(mod, "tests", "GameBuddy.Stardew.Integration.Tests");
  mkdirSync(testDirectory, { recursive: true });
  for (const [name, body] of Object.entries(production)) writeFileSync(join(mod, name), body);
  for (const [name, body] of Object.entries(tests)) writeFileSync(join(testDirectory, name), body);
  return root;
}

const PATCH = [
  "internal sealed class Entry",
  "{",
  "    void Install()",
  "    {",
  '        MethodInfo? activate = AccessTools.Method(typeof(ChatBox), "activate");',
  "        void Use(MethodInfo? target) { _ = target; }",
  "        Use(activate);",
  "    }",
  "}",
].join("\n");

test("a patched engine member no test names is a silent absence waiting to happen", () => {
  const root = fixture({ "Entry.cs": PATCH }, {});
  try {
    const { findings, members } = check(root);
    assert.deepEqual(members, ["ChatBox.activate"]);
    assert.equal(findings.length, 1, `one uncovered patch: ${JSON.stringify(findings)}`);
    assert.ok(
      findings[0].includes("patches ChatBox.activate, which no test names"),
      `the finding names the member and its owner: ${findings[0]}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the same patch, named by a test, reads clean", () => {
  const root = fixture(
    { "Entry.cs": PATCH },
    {
      "EntryTests.cs": [
        "[Fact]",
        "public void TheDraftComesBackThroughActivate()",
        "{",
        '    File.ReadAllText(path).Should().Contain("ChatBox.activate");',
        "}",
      ].join("\n"),
    },
  );
  try {
    assert.deepEqual(check(root).findings, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a comment that names the member covers nothing, because a sentence is not a test", () => {
  const root = fixture(
    { "Entry.cs": PATCH },
    { "EntryTests.cs": "[Fact] public void Mentioned() { /* ChatBox.activate */ }" },
  );
  try {
    const { findings } = check(root);
    assert.equal(findings.length, 1, `a comment must not satisfy the gate: ${JSON.stringify(findings)}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a Mod that patches nothing is blocked, because a population of zero agrees with every assertion", () => {
  const root = fixture({ "Entry.cs": "internal sealed class Entry { }" }, {});
  try {
    assert.equal(check(root).members.length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
