// The observe `asker` vocabulary has ONE authority - the schema's enum - and two restatements that must agree with it.
// MEASURED 2026-12-08: adding a seventh word to `OBSERVE_ASKERS` in the Host left `cross_language_wire_parity` GREEN, because
// that gate compares frames and fields, not the members of a closed vocabulary. A Host-only word would travel to the Mod,
// be normalised to `undeclared`, and the bill would silently lose its payer.
//
// source-invariant: the schema's `asker` enum, `OBSERVE_ASKERS` in `host/src/bridge-protocol/observation-look.ts`, and `DeclaredAskers` in
// `integrations/stardew/BridgeSession.cs` hold the same words, because a word only one end knows is a label that can never
// be read.
// source-expiry: delete this gate when the Host's list and the Mod's set are GENERATED from the schema, so there is no
// second and third spelling left to compare.
// red-proof: inject a word into `host/src/bridge-protocol/observation-look.ts`'s `OBSERVE_ASKERS` and this gate fails naming it while
// `cross_language_wire_parity` still passes - measured 2026-12-08 with `probe_sampler`.
export const gateDeclaration = {
  id: "check-observe-asker-vocabulary",
  domain: "product",
  tier: "l0",
  kind: "contract",
};

import { readFileSync } from "node:fs";
import { withoutComments } from "../../tools/lib/gate-preamble.mjs";

export const SCHEMA = "protocol/bridge-v1.schema.json";
// THE DECLARATION'S OWN HOME. `5c4a985a1` moved `OBSERVE_ASKERS` into the kernel's `bridge-protocol` (the game protocol
// re-exports it for the Stardew schema) and this anchor was left on the old file, where it found the re-export and no words:
// the gate reported `unreadable` - it had stopped grading the vocabulary altogether, while every other suite stayed green.
export const HOST_LIST = "host/src/bridge-protocol/observation-look.ts";
export const MOD_SET = "integrations/stardew/BridgeSession.cs";

const words = (text) => [...text.matchAll(/"([a-z][a-z_]*[a-z])"/gu)].map((match) => match[1]);

/** The enum the schema gives the `asker` member, wherever in the tree it is declared. */
export function schemaAskers(schemaText) {
  const parsed = JSON.parse(schemaText);
  let found = null;
  const walk = (node) => {
    if (found !== null || node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const entry of node) walk(entry);
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === "asker" && value !== null && typeof value === "object" && Array.isArray(value.enum)) {
        found = value.enum.filter((word) => typeof word === "string");
        return;
      }
      walk(value);
    }
  };
  walk(parsed);
  return found ?? [];
}

/** The members of one source declaration, from the `[` … `]` (or `{` … `}`) that follows its anchor. */
export function declarationWords(source, anchor, open, close) {
  const stripped = withoutComments(source);
  const at = stripped.indexOf(anchor);
  if (at < 0) return null;
  const from = stripped.indexOf(open, at);
  if (from < 0) return null;
  const to = stripped.indexOf(close, from);
  if (to < 0) return null;
  return words(stripped.slice(from, to));
}

const compare = (authority, host, mod) => {
  const truth = new Set(authority);
  const findings = [];
  for (const [where, list] of [
    ["host", host],
    ["mod", mod],
  ]) {
    for (const word of list) if (!truth.has(word)) findings.push(`${where}_has_a_word_the_schema_does_not:${word}`);
    for (const word of truth) if (!list.includes(word)) findings.push(`${where}_is_missing_a_word:${word}`);
  }
  return findings;
};

export function auditAskervVabulary({ readFile = (path) => readFileSync(path, "utf8") } = {}) {
  const authority = schemaAskers(readFile(SCHEMA));
  if (authority.length === 0) {
    return Object.freeze({
      verdict: "failed",
      examined: 0,
      findings: Object.freeze(["schema_names_no_asker_enum"]),
      reason: `the authority has no words to compare against, so this gate graded nothing`,
    });
  }
  const host = declarationWords(readFile(HOST_LIST), "OBSERVE_ASKERS", "[", "]");
  const mod = declarationWords(readFile(MOD_SET), "DeclaredAskers", "{", "}");
  const unreadable = [
    ["host", host],
    ["mod", mod],
  ].filter(([, list]) => list === null || list.length === 0);
  if (unreadable.length > 0) {
    return Object.freeze({
      verdict: "unreadable",
      examined: authority.length,
      findings: Object.freeze(unreadable.map(([where]) => `${where}_declaration_unreadable`)),
      reason: `could not read ${unreadable.map(([where]) => where).join(", ")}, so agreement was not judged`,
    });
  }
  const findings = compare(authority, host, mod);
  return Object.freeze({
    verdict: findings.length > 0 ? "failed" : "passed",
    examined: authority.length,
    host: Object.freeze(host),
    mod: Object.freeze(mod),
    findings: Object.freeze(findings),
    reason:
      findings.length > 0
        ? findings.join(" · ")
        : `${String(authority.length)} word(s) in the schema, the Host list and the Mod set`,
  });
}

const SELF_CHECK = [
  [
    "three spellings that agree pass",
    {
      [SCHEMA]: '{"asker":{"enum":["pump_aged","launcher"]}}',
      [HOST_LIST]: 'OBSERVE_ASKERS = Object.freeze(["pump_aged","launcher"] as const);',
      [MOD_SET]: 'DeclaredAskers = new HashSet<string> { "pump_aged", "launcher" };',
    },
    0,
  ],
  [
    "a word only the Host knows is named",
    {
      [SCHEMA]: '{"asker":{"enum":["pump_aged"]}}',
      [HOST_LIST]: 'OBSERVE_ASKERS = Object.freeze(["pump_aged","probe_sampler"] as const);',
      [MOD_SET]: 'DeclaredAskers = new HashSet<string> { "pump_aged" };',
    },
    1,
  ],
  [
    "a word the Mod dropped is named",
    {
      [SCHEMA]: '{"asker":{"enum":["pump_aged","launcher"]}}',
      [HOST_LIST]: 'OBSERVE_ASKERS = Object.freeze(["pump_aged","launcher"] as const);',
      [MOD_SET]: 'DeclaredAskers = new HashSet<string> { "pump_aged" };',
    },
    1,
  ],
];

const main = () => {
  if (process.argv.includes("--self-check")) {
    const checks = SELF_CHECK.map(([name, files, expected]) => {
      const reading = auditAskervVabulary({ readFile: (path) => files[path] ?? "" });
      return [name, reading.findings.length === expected, reading.findings];
    });
    for (const [name, ok, findings] of checks) {
      process.stdout.write(`  ${ok ? "ok" : "MISMATCH"} ${name}${ok ? "" : ` · got ${JSON.stringify(findings)}`}\n`);
    }
    const failed = checks.filter(([, ok]) => !ok);
    process.stdout.write(
      failed.length === 0
        ? `self-check passed · examined ${String(checks.length)} directions\n`
        : `self-check failed · ${String(failed.length)} of ${String(checks.length)} directions\n`,
    );
    process.exit(failed.length === 0 ? 0 : 1);
  }
  const reading = auditAskervVabulary();
  process.stdout.write(
    `observe_asker_vocabulary: ${reading.verdict} · examined ${String(reading.examined)} word(s)` +
      (reading.host === undefined ? "" : ` · host ${String(reading.host.length)} · mod ${String(reading.mod.length)}`) +
      `\n  ${reading.reason}\n`,
  );
  process.exit(reading.verdict === "passed" ? 0 : 1);
};

if (process.argv[1] !== undefined && /check-observe-asker-vocabulary\.mjs$/u.test(process.argv[1].replace(/\\/gu, "/")))
  main();
