// red-proof: inject a word into the Host's `OBSERVE_ASKERS` (or drop one from the Mod's `DeclaredAskers`) and
// `auditAskervVabulary` names it as `host_has_a_word_the_schema_does_not:<word>` / `mod_is_missing_a_word:<word>` while the
// wire-parity gate stays green - a Host-only word travels to the Mod, is normalised to `undeclared`, and the bill silently
// loses its payer. A schema with no asker enum and an unreadable declaration are their own verdicts, never a pass.
import assert from "node:assert/strict";
import test from "node:test";

import {
  auditAskervVabulary,
  declarationWords,
  HOST_LIST,
  SCHEMA,
  schemaAskers,
} from "./check-observe-asker-vocabulary.mjs";

const WORDS = ["pump_aged", "pump_opening", "catalog_chase", "stale_retake", "model", "launcher"];

const schemaText = (words = WORDS) =>
  JSON.stringify({ definitions: { observe: { properties: { asker: { enum: words } } } } }, null, 2);

const hostText = (words = WORDS) =>
  `export const OBSERVE_ASKERS = Object.freeze([\n${words.map((w) => `  "${w}",`).join("\n")}\n] as const);`;

const modText = (words = WORDS) =>
  `internal static class BridgeSession\n{\n    private static readonly HashSet<string> DeclaredAskers = new(StringComparer.Ordinal)\n    {\n${words.map((w) => `        "${w}",`).join("\n")}\n    };\n}`;

/** The gate with its three reads replaced, so a fixture tree needs no files on disk. */
const audit = ({ schema = schemaText(), host = hostText(), mod = modText() } = {}) =>
  auditAskervVabulary({ readFile: (path) => (path === SCHEMA ? schema : path === HOST_LIST ? host : mod) });

test("the real tree agrees, and the verdict names how many words it examined", () => {
  const report = auditAskervVabulary();
  assert.deepEqual(report.findings, []);
  assert.equal(report.verdict, "passed");
  assert.equal(report.examined, WORDS.length);
  assert.deepEqual(report.host, WORDS);
});

test("a word only the Host knows is a finding, which is the whole reason this gate exists", () => {
  // MEASURED 2026-12-08: adding `probe_sampler` to the Host left `cross_language_wire_parity` green, because that gate
  // compares frames and fields rather than the members of a closed vocabulary.
  const report = audit({ host: hostText([...WORDS, "probe_sampler"]) });
  assert.equal(report.verdict, "failed");
  assert.deepEqual(report.findings, ["host_has_a_word_the_schema_does_not:probe_sampler"]);
});

test("a word the Mod forgot is a finding, named from the authority's side", () => {
  const report = audit({ mod: modText(WORDS.filter((word) => word !== "stale_retake")) });
  assert.deepEqual(report.findings, ["mod_is_missing_a_word:stale_retake"]);
});

test("a schema with no asker enum is blocked, never a pass over nothing", () => {
  const report = audit({ schema: JSON.stringify({ definitions: {} }) });
  assert.equal(report.verdict, "failed");
  assert.deepEqual(report.findings, ["schema_names_no_asker_enum"]);
  assert.equal(report.examined, 0);
});

test("an unreadable declaration is its own verdict, so silence does not read as agreement", () => {
  const report = audit({ host: "// the list moved and nothing here names it\n" });
  assert.equal(report.verdict, "unreadable");
  assert.deepEqual(report.findings, ["host_declaration_unreadable"]);
});

test("the readers find the enum and the two declarations where they really are", () => {
  assert.deepEqual(schemaAskers(schemaText(["a_b"])), ["a_b"]);
  assert.deepEqual(schemaAskers(JSON.stringify({ nothing: true })), []);
  assert.deepEqual(declarationWords(hostText(["a_b"]), "OBSERVE_ASKERS", "[", "]"), ["a_b"]);
  assert.equal(declarationWords("no such anchor", "OBSERVE_ASKERS", "[", "]"), null);
});
