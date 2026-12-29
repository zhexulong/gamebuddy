#!/usr/bin/env node
// Falsifiers for tools/check-gate-premises.mjs.
//
// The claim this file protects: a source gate's declared inputs exist, so a gate cannot be red for a reason that is not
// its subject. Two real gates were red for exactly that reason for a week - the commit that deleted the HUD module told
// neither the consumer gate nor the analyzer the gap gate spawns - and the decisive case below is that commit replayed
// through this gate, not a fixture invented here.
//
// red-proof: history  `checkPremises` over the two gates' `213cde50` texts names the deleted module for BOTH gates, with
//   `missing 2` - the spawned analyzer is discovered from the gate's own spawn table, with no hand-written registry row.
// red-proof: inject  a registry row whose gate is a hand-written source declaring a path that does not exist reddens
//   `gate_premise_missing:<gate>:<path>` (the mechanism on its own, without the git history).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { checkPremises, deriveInputs, deriveSpawnedScripts, inputExists, report } from "./check-gate-premises.mjs";
import { EXEMPTIONS } from "./check-prelive-gate-registry.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The commit that deleted the HUD: its own tree is where both gates named a file that was already gone. */
const DELETION_COMMIT = "213cde50";
/**
 * The two gates AS THEY WERE AT THAT COMMIT, named by the paths they had then.
 *
 * `676127db5` moved every gate from `tools/` to `gates/<domain>/`, and a replay that names today's path asks `git show`
 * for a file that did not exist yet - the reading then reports `gate_premise_gate_missing` for a true fact about the
 * revision, which is a category error in the question rather than a finding about the tree.
 */
const CONSUMERS_GATE = "tools/check-stardew-observation-consumers.mjs";
const GAP_GATE = "tools/check-stardew-observation-gap.mjs";
/** The same two gates as this tree publishes them, which is what the derived population must still contain. */
const CONSUMERS_GATE_TODAY = "gates/stardew/check-stardew-observation-consumers.mjs";
const GAP_GATE_TODAY = "gates/stardew/check-stardew-observation-gap.mjs";
const ANALYZER = "integrations/stardew/action-development/src/analysis/stardew-action-inventory-reconciliation.mjs";
const DELETED_INPUT = "host/src/snapshot-hud.ts";

function fromHistory(revision, path) {
  return execFileSync("git", ["show", `${revision}:${path}`], { cwd: ROOT, encoding: "utf8" });
}

/** A registry whose `read` answers from git history: the tree as it was, checked against the tree as it is. */
function premisesAt(revision, gates) {
  return checkPremises({
    root: ROOT,
    registry: gates,
    read: (path) => fromHistory(revision, path),
  });
}

test("an input is declared in three shapes, and prose about a path is not a declaration", () => {
  const source = [
    "/**",
    " * A header that discusses `host/src/snapshot-hud.ts` is documentation, not an input.",
    " */",
    'export const LOOKUP_SOURCE = "host/src/game-lookup.ts";',
    "export const RENDERER_SOURCES = Object.freeze([",
    '  { path: "host/src/fact-brief.ts", audience: COMPANION },',
    "]);",
    "export const REQUIRED_INPUTS = Object.freeze([",
    '  "integrations/stardew/action-development/contracts/generated/action-surface.v1.json",',
    "]);",
    'const MESSAGE = "render it in host/src/fact-brief.ts";',
    'export const AUDIENCE = "companion";',
  ].join("\n");
  assert.deepEqual(deriveInputs(source), [
    "host/src/fact-brief.ts",
    "host/src/game-lookup.ts",
    "integrations/stardew/action-development/contracts/generated/action-surface.v1.json",
  ]);
  assert.deepEqual(deriveInputs("export const NOTHING = 1;"), [], "a module with no declared input derives nothing");
});

test("a declared input that is gone reddens by name, with the three counts printed", () => {
  const gate = "tools/check-planted-premise.mjs";
  const result = checkPremises({
    root: ROOT,
    registry: [{ gate }],
    read: (path) => (path === gate ? `export const HUD_SOURCE = "${DELETED_INPUT}";` : ""),
  });
  assert.equal(result.status, "failed");
  assert.deepEqual(
    result.findings.map((finding) => finding.code),
    [`gate_premise_missing:${gate}:${DELETED_INPUT}`],
  );
  assert.equal(result.gates, 1);
  assert.equal(result.inputs, 1);
  assert.equal(result.missing, 1, "the count names the same set the findings do");

  const lines = [];
  const exitCode = report(result, { write: (text) => lines.push(text) });
  assert.equal(exitCode, 1);
  assert.match(
    lines.join("\n"),
    /gate_premises: gates examined 1 of 1 · inputs checked 1 · missing 1/u,
    "the population is printed, because `missing 1` means nothing without what was examined",
  );
  assert.match(lines.join("\n"), new RegExp(`gate_premise_missing:${gate}:${DELETED_INPUT}`, "u"));
});

test("the deletion commit's own gate text names the file it deleted, for both gates", () => {
  // The population is TODAY's two gates and the revision is THEN: a gate written after 213cde50 did not exist to name
  // anything at it, so it is not part of that reading. Handing it over anyway reports `gate_premise_gate_missing` - a
  // true fact about the revision and a category error in the question - so the population is the rows that existed then.
  const present = [
    { gate: "tools/check-stardew-observation-gap.mjs" },
    { gate: "tools/check-stardew-observation-consumers.mjs" },
  ].filter((row) => {
    try {
      fromHistory(DELETION_COMMIT, row.gate);
      return true;
    } catch {
      return false;
    }
  });
  assert.ok(
    present.some((row) => row.gate === GAP_GATE) && present.some((row) => row.gate === CONSUMERS_GATE),
    "the two gates this reading is about both existed at that commit",
  );
  const result = premisesAt(DELETION_COMMIT, present);
  assert.equal(result.status, "failed");
  // Other inputs those old gate texts named have moved since; the reading under test is the deleted HUD, named for both
  // gates.
  assert.deepEqual(
    result.findings
      .filter((finding) => finding.path === DELETED_INPUT)
      .map((finding) => finding.code)
      .sort(),
    [`gate_premise_missing:${CONSUMERS_GATE}:${DELETED_INPUT}`, `gate_premise_missing:${GAP_GATE}:${DELETED_INPUT}`],
    "the commit that deleted the HUD is the reading this gate exists to produce",
  );
  assert.ok(result.missing >= 2, `the deleted HUD is counted with the rest: missing ${result.missing}`);
  assert.ok(result.inputs > 10, `the population is the whole premise, not one path: examined ${result.inputs}`);
});

test("the gate that SPAWNS the analyzer inherits its inputs automatically, with no hand-written registry row", () => {
  const inherited = premisesAt(DELETION_COMMIT, [{ gate: "tools/check-stardew-observation-gap.mjs" }]);
  assert.ok(
    inherited.findings.some(
      (finding) => finding.gate === "tools/check-stardew-observation-gap.mjs" && finding.path === DELETED_INPUT,
    ),
    "the spawner inherits the analyzer's input from the CLI scripts its own code spawns",
  );

  const withoutSpawnInheritance = checkPremises({
    root: ROOT,
    registry: [{ gate: "tools/check-planted-plain.mjs" }],
    read: () => 'export const OWN_INPUT = "host/src/planted-own.ts";',
    exists: (path) => path === "host/src/planted-own.ts",
  });
  assert.deepEqual(withoutSpawnInheritance.findings, [], "a gate with no spawn inherits nothing it did not declare");
});

test("a spawned CLI script's declared inputs are inherited through a constant or a spawn argument", () => {
  const gate = "gates/stardew/check-planted-spawn.mjs";
  const analyzer = "integrations/planted/analyzer.mjs";
  const sources = new Map([
    [
      gate,
      [
        'const ANALYSIS = "integrations/planted";',
        'export function steps() { return [{ args: [`${ANALYSIS}/analyzer.mjs`, "--flag"] }]; }',
        "spawnSync(process.execPath, steps()[0].args);",
      ].join("\n"),
    ],
    [analyzer, 'export const SPAWN_INPUT = "host/src/planted-spawn-input.ts";\n'],
  ]);
  const result = checkPremises({
    root: ROOT,
    registry: [{ gate }],
    read: (path) => {
      if (!sources.has(path)) throw new Error(`ENOENT ${path}`);
      return sources.get(path);
    },
    exists: (path) => path !== "host/src/planted-spawn-input.ts",
  });
  assert.deepEqual(
    result.findings.map((finding) => finding.code),
    [`gate_premise_missing:${gate}:host/src/planted-spawn-input.ts`],
    "the spawn target's own declaration is inherited automatically",
  );
  assert.deepEqual(result.derived[0].modulesRead, [gate, analyzer]);
  assert.ok(result.derived[0].inputs.includes("host/src/planted-spawn-input.ts"));
  assert.deepEqual(deriveSpawnedScripts(sources.get(gate)), [analyzer]);
});

test("a gate that declares no input, a gate that is gone, and an empty registry are all reported", () => {
  const unread = checkPremises({
    root: ROOT,
    registry: [{ gate: "tools/check-planted-silent.mjs" }],
    read: () => "export const NOTHING = 1;",
  });
  assert.deepEqual(
    unread.findings.map((finding) => finding.code),
    ["gate_premise_unread:tools/check-planted-silent.mjs"],
  );

  const absent = checkPremises({
    root: ROOT,
    registry: [{ gate: "tools/check-deleted-gate.mjs" }],
    read: () => {
      throw new Error("ENOENT");
    },
  });
  assert.deepEqual(
    absent.findings.map((finding) => finding.code),
    ["gate_premise_gate_missing:tools/check-deleted-gate.mjs"],
  );

  const empty = checkPremises({ root: ROOT, registry: [] });
  assert.deepEqual(
    empty.findings.map((finding) => finding.code),
    ["gate_premise_registry_empty"],
  );
  const lines = [];
  assert.equal(report(empty, { write: (text) => lines.push(text) }), 2, "zero population is blocked, not green");
  assert.match(lines.join("\n"), /gates examined 0 of 0 · inputs checked 0 · missing 0/u);
  assert.match(lines.join("\n"), /a green run reads gates examined >= 1/u);
});

test("a glob input must match something, and a directory input is its own existence", () => {
  assert.equal(inputExists({ root: ROOT, path: "tools/lib/*.mjs" }), true);
  assert.equal(
    inputExists({ root: ROOT, path: "tools/lib/deleted-*.mjs" }),
    false,
    "a glob matching nothing is missing",
  );
  assert.equal(inputExists({ root: ROOT, path: "host/src" }), true);
  assert.equal(inputExists({ root: ROOT, path: "host/src/not-a-directory" }), false);
});

test("the real tree passes, and the population is the repository's own gate list rather than a registry sample", () => {
  const result = checkPremises({ root: ROOT });
  assert.deepEqual(result.findings, [], `HEAD must be green: ${JSON.stringify(result.findings)}`);
  assert.equal(result.status, "passed");
  // Measured 2026-12-07 before this widening: `gates examined 5 · inputs checked 27`. The population is now every gate
  // file the registry publishes, so a gate written tomorrow is covered without an edit here - and the two gates this
  // reading was written for are still required BY NAME inside it, because a population that quietly dropped them would
  // otherwise pass.
  assert.ok(
    result.gates > 100,
    `gates examined ${result.gates}: the old hand-kept registry examined 5, and a reading this small is the defect`,
  );
  assert.ok(result.gates <= result.population, "a derived gate is one of the population, never a new member");
  assert.ok(result.inputs >= 400, `examined ${result.inputs} inputs: the registry read 27`);
  for (const row of result.derived) assert.ok(row.inputs.length > 0, `${row.gate} derived no input at all`);
  for (const gate of [GAP_GATE_TODAY, CONSUMERS_GATE_TODAY])
    assert.ok(
      result.derived.some((row) => row.gate === gate),
      `${gate} left the population; the register is not a sample outside the derived set`,
    );
  const gap = result.derived.find((row) => row.gate === GAP_GATE_TODAY);
  assert.ok(gap.modulesRead.includes(ANALYZER), "the analyzer the gap gate spawns is followed without a registry row");
  assert.ok(
    gap.inputs.includes("host/src/extensions/stardew/bridge/snapshot-projection-coverage.ts"),
    "the spawned analyzer's own declared input reaches the gap gate's premise set",
  );
});

test("a split source module reddens the gate that still names the old path", () => {
  // The shape this reading exists to catch: `host/src/extensions/stardew/bridge/protocol.ts` is split into `protocol-action-descriptor.ts`, and a
  // gate that still declares the old constant keeps compiling and keeps finding nothing. `exists` answers for the tree
  // this suite is about, so the mechanism is the gate's own.
  const gate = "gates/arch/check-planted-split.mjs";
  const result = checkPremises({
    root: ROOT,
    registry: [{ gate }],
    read: () =>
      [
        'export const DESCRIPTOR_SOURCE = "host/src/extensions/stardew/bridge/protocol-action-descriptor.ts";',
        'export const PROTOCOL_SOURCE = "host/src/extensions/stardew/bridge/protocol.ts";',
        "",
      ].join("\n"),
    exists: (path) => path !== "host/src/extensions/stardew/bridge/protocol.ts",
  });
  assert.equal(result.status, "failed");
  assert.deepEqual(
    result.findings.map((finding) => finding.code),
    [`gate_premise_missing:${gate}:host/src/extensions/stardew/bridge/protocol.ts`],
    "the module that still exists is not reported, and the split one is named by path",
  );
});

test("a recorded exemption whose premise comes back is stale rather than silently kept", () => {
  const gate = "gates/arch/check-planted-recorded.mjs";
  const baseline = new Map([
    [
      `${gate}::host/src/extensions/stardew/bridge/protocol.ts`,
      { gate, path: "host/src/extensions/stardew/bridge/protocol.ts", reason: "recorded while the module was split" },
    ],
  ]);
  const result = checkPremises({
    root: ROOT,
    registry: [{ gate }],
    read: () => 'export const PROTOCOL_SOURCE = "host/src/extensions/stardew/bridge/protocol.ts";',
    exists: () => true,
    baseline,
  });
  assert.deepEqual(
    result.findings.map((finding) => finding.code),
    [`gate_premise_baseline_stale:${gate}::host/src/extensions/stardew/bridge/protocol.ts`],
    "an exemption expires on its own: the record must be deleted, not kept for company",
  );

  const missing = checkPremises({
    root: ROOT,
    registry: [{ gate }],
    read: () => 'export const PROTOCOL_SOURCE = "host/src/extensions/stardew/bridge/protocol.ts";',
    exists: () => false,
    baseline,
  });
  assert.deepEqual(missing.findings, [], "a recorded premise that is still absent is the recorded case, not a finding");
});

test("a gate's imports are followed, so a declaration it inherits is its premise too", () => {
  const gate = "gates/arch/check-planted-import.mjs";
  const sources = new Map([
    [gate, 'import { HUD_SOURCE } from "../../tools/lib/planted-declaration.mjs";\n'],
    ["tools/lib/planted-declaration.mjs", 'export const HUD_SOURCE = "host/src/snapshot-hud.ts";\n'],
  ]);
  const result = checkPremises({
    root: ROOT,
    registry: [{ gate }],
    read: (path) => {
      if (!sources.has(path)) throw new Error(`ENOENT ${path}`);
      return sources.get(path);
    },
    exists: () => false,
  });
  assert.deepEqual(
    result.findings.map((finding) => finding.code),
    [`gate_premise_missing:${gate}:host/src/snapshot-hud.ts`],
    "the gate's own file names no path; the premise arrives through the import chain",
  );
  assert.deepEqual(result.derived[0].modulesRead, [gate, "tools/lib/planted-declaration.mjs"]);
});

test("the gate is reachable: a script runs it, and the prelive register says where", () => {
  const scripts = JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf8")).scripts ?? {};
  const declared = Object.entries(scripts).filter(([, command]) =>
    command.includes("gates/meta/check-gate-premises.mjs"),
  );
  assert.ok(declared.length > 0, "a gate no script runs is indistinguishable from a passing one");
  const entry = EXEMPTIONS.find((exemption) => exemption.path === "gates/meta/check-gate-premises.mjs");
  assert.ok(entry, "the prelive register must carry a row for it, or `gate_forgotten` is the verdict");
  assert.ok(
    typeof entry.runsIn === "string" && entry.runsIn.length > 0,
    "the row must say where it runs, not only that it exists",
  );
});

test("a public checkout skips declared paths under absent external mounts; a present mount still reports a missing document", () => {
  const cases = [
    ["design", "design/fact-authority.md"],
    ["ref/external/StardewValleyDecompiled", "ref/external/StardewValleyDecompiled"],
  ];
  for (const [mount, premise] of cases) {
    const gate = "gates/sample/check-external-premise.mjs";
    const source = "const PREMISE = " + JSON.stringify(premise) + ";" + String.fromCharCode(10);
    const read = (file) => {
      if (file === gate) return source;
      throw new Error("missing " + file);
    };
    const files = new Map();
    const exists = (path) => files.has(path);
    const absent = checkPremises({ root: ROOT, registry: [{ gate }], gates: [gate], read, exists });
    assert.deepEqual(absent.findings, []);
    assert.equal(absent.skippedExternal, 1);
    assert.equal(absent.inputs, 0);
    files.set(mount, true);
    const missing = checkPremises({ root: ROOT, registry: [{ gate }], gates: [gate], read, exists });
    assert.equal(missing.skippedExternal, 0);
    assert.equal(missing.inputs, 1);
    assert.deepEqual(
      missing.findings.map((entry) => entry.code),
      premise === mount ? [] : ["gate_premise_missing:" + gate + ":" + premise],
    );
  }
});
