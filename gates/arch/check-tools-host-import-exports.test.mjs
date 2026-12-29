/**
 * Falsifiers for `gates/arch/check-tools-host-import-exports.mjs`.
 *
 * red-proof: inject  delete an exported Host binding from `host/src/*.ts`, move a binding without updating
 *   a dynamic `Promise.all` / `await import(...)` caller, load a Host module through a probe loader (an `existsSync` probe
 *   plus a load at the point of use) that names a member the Host does not export, hand a Host artifact to a call the
 *   derivation cannot read as a load, or drop the checked population below its recorded floor -> `host_export_missing` /
 *   `host_module_missing` / `host_load_unread` / `host_binding_population_shrank` naming caller, line, symbol and target
 *   (gates/arch/check-tools-host-import-exports.test.mjs).
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { checkToolsHostImportExports } from "./check-tools-host-import-exports.mjs";

function makeFixtureTree(files) {
  const root = mkdtempSync(join(tmpdir(), "tools-host-exports-"));
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content, "utf8");
  }
  return root;
}

test("the live repository's tools/ and gates/ references to host/dist-test/*.js match host/src/*.ts exports", async () => {
  const report = await checkToolsHostImportExports();
  assert.equal(report.status, "passed", JSON.stringify(report.findings, null, 2));
  assert.ok(report.bindings >= 30, `expected >= 30 checked bindings, saw ${report.bindings}`);
  assert.ok(report.hostModules >= 10, `expected >= 10 host modules, saw ${report.hostModules}`);
  // The floor is this tree's recorded population, and a reading below it means a caller changed shape into something the
  // derivation does not read. Measured 2026-11-24, when nine tools moved to probe loaders and the gate read `143 bindings`
  // over `20` files against `157` before the move.
  assert.ok(report.floor >= 157, `the recorded floor dropped to ${report.floor}`);
  assert.ok(report.bindings >= report.floor, `checked ${report.bindings} bindings, floor ${report.floor}`);
});

test("MUTATION: moving or deleting a Host export breaks static ESM callers by name and line", async () => {
  const root = makeFixtureTree({
    "host/src/identity-profile.ts": "export const KEEP = 1;\n",
    "tools/e2e.mjs":
      'import { KEEP, buildChatCompanionSystemPrompt } from "../host/dist-test/identity-profile.js";\nconsole.log(KEEP, buildChatCompanionSystemPrompt);\n',
  });
  try {
    const report = await checkToolsHostImportExports({ root });
    assert.equal(report.status, "failed");
    assert.deepEqual(
      report.findings.map((f) => [f.code, f.file, f.line, f.symbol, f.target]),
      [["host_export_missing", "tools/e2e.mjs", 1, "buildChatCompanionSystemPrompt", "host/src/identity-profile.ts"]],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("MUTATION: dynamic Promise.all, loader wrapper, and member-access callers detect moved exports", async () => {
  const root = makeFixtureTree({
    "host/src/identity-profile.ts": "export function readIdentityProfile() {}\n",
    "host/src/extensions/stardew/tools/action-registry.ts": "export const STARDEW_ACTION_TOOL_NAMES = {};\n",
    "tools/wire-capture.mjs": [
      'const HOST_ROOT = join(dir, "host");',
      "export async function load() {",
      "  const [{ STARDEW_ACTION_TOOL_NAMES }, { COMPANION_ACTION_SYNTAX }] = await Promise.all([",
      '    import(pathToFileURL(join(HOST_ROOT, "dist-test", "extensions", "stardew", "tools", "action-registry.js")).href),',
      '    import(pathToFileURL(join(HOST_ROOT, "dist-test", "identity-profile.js")).href),',
      "  ]);",
      "  return { STARDEW_ACTION_TOOL_NAMES, COMPANION_ACTION_SYNTAX };",
      "}",
    ].join("\n"),
    "tools/wire-contract.test.mjs": [
      'const HOST_TEST_ROOT = join(fileURLToPath(new URL("../host/", import.meta.url)), "dist-test");',
      "const loadTestModule = (module) => import(pathToFileURL(join(HOST_TEST_ROOT, module)).href);",
      "async function anchor() {",
      '  const mod = await import(pathToFileURL(join(HOST_TEST_ROOT, "identity-profile.js")).href);',
      '  const [{ COMPANION_ACTION_SYNTAX }] = await Promise.all([loadTestModule("identity-profile.js")]);',
      "  return mod.COMPANION_ACTION_SYNTAX ?? COMPANION_ACTION_SYNTAX;",
      "}",
    ].join("\n"),
  });
  try {
    const report = await checkToolsHostImportExports({ root });
    assert.equal(report.status, "failed");
    assert.deepEqual(report.findings.map((f) => `${f.code}:${f.file}:${f.line}:${f.symbol}`).sort(), [
      "host_export_missing:tools/wire-capture.mjs:5:COMPANION_ACTION_SYNTAX",
      "host_export_missing:tools/wire-contract.test.mjs:5:COMPANION_ACTION_SYNTAX",
      "host_export_missing:tools/wire-contract.test.mjs:6:COMPANION_ACTION_SYNTAX",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("MUTATION: barrel `export *` re-exports pass cleanly and a deleted module reports host_module_missing", async () => {
  const root = makeFixtureTree({
    "host/src/pkg/internal.ts": "export async function createHelper() {}\nexport type HelperType = string;\n",
    "host/src/pkg/index.ts": 'export * from "./internal.js";\n',
    "tools/caller.mjs": [
      'import { createHelper } from "../host/dist-test/pkg/index.js";',
      'import { anything } from "../host/dist-test/deleted.js";',
    ].join("\n"),
  });
  try {
    const report = await checkToolsHostImportExports({ root });
    assert.equal(report.status, "failed");
    assert.deepEqual(
      report.findings.map((f) => [f.code, f.target]),
      [["host_module_missing", "host/src/deleted.ts"]],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("MUTATION: importing a pure TypeScript type alias as a runtime binding is rejected", async () => {
  const root = makeFixtureTree({
    "host/src/mod.ts": "export type OnlyAType = { ok: true };\n",
    "tools/caller.mjs": 'import { OnlyAType } from "../host/dist-test/mod.js";\nconsole.log(OnlyAType);\n',
  });
  try {
    const report = await checkToolsHostImportExports({ root });
    assert.equal(report.status, "failed");
    assert.equal(report.findings[0]?.code, "host_export_missing");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an empty population exits blocked rather than passing silently", async () => {
  const root = makeFixtureTree({ "tools/plain.mjs": "export const a = 1;\n" });
  try {
    const report = await checkToolsHostImportExports({ root });
    assert.equal(report.status, "blocked");
    assert.equal(report.findings[0]?.code, "tools_host_imports_population_empty");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("MUTATION: every probe-loader spelling is read, and a member it names that the Host does not export is rejected", async () => {
  const root = makeFixtureTree({
    "host/src/extensions/stardew/bridge/protocol.ts": "export const validateBridgeMessage = () => true;\n",
    "host/src/extensions/stardew/stardew-receipt-corpus.ts": "export const RECEIPT_CORPUS_SCHEMA = {};\n",
    "tools/probe-url.mjs": [
      'const BRIDGE_PROTOCOL = new URL("../host/dist-test/extensions/stardew/bridge/protocol.js", import.meta.url);',
      "function hostArtifact(url, fact) {",
      "  if (!existsSync(url)) throw new Error(fact);",
      "  return import(url.href);",
      "}",
      'const { validateBridgeMessage, validateBridgeEnvelope } = await hostArtifact(BRIDGE_PROTOCOL, "the protocol");',
    ].join("\n"),
    "tools/probe-require.mjs": [
      'const RECEIPT_CORPUS_ARTIFACT = "../host/dist-test/extensions/stardew/stardew-receipt-corpus.js";',
      "const requireFromHere = createRequire(import.meta.url);",
      "const { RECEIPT_CORPUS_SCHEMA, modSourceDigest } = requireFromHere(RECEIPT_CORPUS_ARTIFACT);",
    ].join("\n"),
  });
  try {
    const report = await checkToolsHostImportExports({ root });
    assert.equal(report.status, "failed");
    assert.deepEqual(report.findings.map((f) => `${f.code}:${f.file}:${f.line}:${f.symbol}`).sort(), [
      "host_export_missing:tools/probe-require.mjs:3:modSourceDigest",
      "host_export_missing:tools/probe-url.mjs:6:validateBridgeEnvelope",
    ]);
    // Both spellings are CHECKED rather than merely noticed: the four named members are four bindings, and the two that
    // exist pass.
    assert.equal(report.bindings, 4);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("MUTATION: a Host load the derivation cannot read is named, instead of shrinking the population quietly", async () => {
  const root = makeFixtureTree({
    "host/src/extensions/stardew/bridge/protocol.ts": "export const validateBridgeMessage = () => true;\n",
    "tools/unread-destructure.mjs": [
      'const BRIDGE_PROTOCOL = new URL("../host/dist-test/extensions/stardew/bridge/protocol.js", import.meta.url);',
      "const { validateBridgeMessage } = await pickAnArtifact(BRIDGE_PROTOCOL);",
    ].join("\n"),
    "tools/unread-template.mjs": [
      "const entry = pickEntry();",
      "const loaded = await import(`../host/dist-test/${entry}`);",
      "console.log(loaded);",
    ].join("\n"),
  });
  try {
    const report = await checkToolsHostImportExports({ root });
    assert.equal(report.status, "failed");
    assert.deepEqual(
      report.findings.map((f) => `${f.code}:${f.file}:${f.line}`).sort(),
      ["host_load_unread:tools/unread-destructure.mjs:2", "host_load_unread:tools/unread-template.mjs:2"],
      "a shape this derivation cannot read must be a finding, because that is how this gate's population emptied",
    );
    assert.equal(report.bindings, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("MUTATION: a population that GREW leaves the mark behind, and says how to raise it", async () => {
  // A mark that is never raised is the same silent slack as a constant floor: `157` against a tree measuring `243` would
  // have let eighty-six checks vanish. Growth is therefore named, and `--update` is the only way to raise the mark.
  const root = makeFixtureTree({
    "host/src/mod.ts": "export const KEEP = 1;\n",
    "tools/caller.mjs": 'import { KEEP } from "../host/dist-test/mod.js";\n',
  });
  try {
    const grew = await checkToolsHostImportExports({ root, populationFloor: 0 });
    assert.equal(grew.status, "failed");
    assert.deepEqual(
      grew.findings.map((f) => f.code),
      ["host_binding_population_unrecorded_growth"],
    );
    assert.match(grew.findings[0].detail, /1 more than the recorded high-water mark of 0/u);
    assert.match(grew.findings[0].detail, /--update/u);
    const recorded = await checkToolsHostImportExports({ root, populationFloor: 1 });
    assert.equal(recorded.status, "passed");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("MUTATION: a population below the recorded floor fails even when every check it did make passed", async () => {
  const root = makeFixtureTree({
    "host/src/mod.ts": "export const KEEP = 1;\n",
    "tools/caller.mjs": 'import { KEEP } from "../host/dist-test/mod.js";\n',
  });
  try {
    const below = await checkToolsHostImportExports({ root, populationFloor: 4 });
    assert.equal(below.status, "failed");
    assert.deepEqual(
      below.findings.map((f) => f.code),
      ["host_binding_population_shrank"],
    );
    assert.match(below.findings[0].detail, /below the recorded high-water mark of 4/u);
    const met = await checkToolsHostImportExports({ root, populationFloor: 1 });
    assert.equal(met.status, "passed");
    assert.equal(met.floor, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
