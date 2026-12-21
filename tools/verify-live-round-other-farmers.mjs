#!/usr/bin/env node
/**
 * `node tools/verify-live-round-other-farmers.mjs <runRoot>` — what a LIVE round's other-farmer rows look like, read back
 * through the wire contract.
 *
 * WHY THIS EXISTS. A live round's timeline is the MOD's own reading of the world. What decides whether a row may reach the
 * model is the contract both sides are held to, and the contract is `protocol/bridge-v1.schema.json` — the language-neutral
 * declaration whose agreement with the Host's runtime predicate is itself a test
 * (`host/src/declaration-agreement.test.ts`, `host/src/schema-contract.test.ts`). So the reader loads that schema and
 * validates each row against `$defs.otherFarmer`: one authority, no second copy of the member set, and no import of the
 * Host's disposable test artifact from `tools/` (which `.dependency-cruiser.tools.cjs` refuses by name).
 *
 * WHAT IT PRINTS, and what each number means:
 *   snapshots examined                  every `type: snapshot` entry in `<runRoot>/trace/timeline.jsonl`
 *   carrying an other-farmer row        snapshots where the companion had another human on her own map
 *   rows / admitted                     each row through the schema's `otherFarmer` definition
 *   omitted total                       `otherFarmersOmitted` across the run: humans in the world and not on this map
 *   members present                     which of the family's six `edge_diff_only` members the live rows carried
 *   model-facing `同伴动态` digests       the digest lines the model was actually given, read from her session transcript
 *
 * A round that published no row is REPORTED as `not_measured` (exit 2), never as a pass: a topology where the two bodies
 * never share a map proves nothing about the family.
 *
 * red-proof: inject  a live row with `staminaBand` removed (or any member the schema requires) -> `$defs.otherFarmer`
 *                    refuses it, `refused` counts it, the offending row is printed, and the exit code is 1. Measured on
 *                    round-percept-b by deleting one member from the first row of a copy of the timeline.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The six members this family added for the perception diff, in the order the policy declares them. */
const EDGE_ONLY_MEMBERS = Object.freeze([
  "hatDisplayName",
  "shirtDisplayName",
  "pantsDisplayName",
  "bootsDisplayName",
  "staminaBand",
  "witnessedNpcEvents",
]);

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCHEMA_PATH = join(REPOSITORY_ROOT, "protocol", "bridge-v1.schema.json");

const runRoot = process.argv[2];
if (runRoot === undefined) {
  process.stderr.write("usage: node tools/verify-live-round-other-farmers.mjs <runRoot>\n");
  process.exit(64);
}

const schema = JSON.parse(readFileSync(SCHEMA_PATH, "utf8"));
const definition = schema.$defs?.otherFarmer;
if (definition === undefined) {
  process.stderr.write("live_round_no_family_definition: the schema declares no $defs.otherFarmer\n");
  process.exit(2);
}

/**
 * One row against the CONTRACT, with every rule read out of the schema document rather than re-spelt here.
 *
 * The definition declares `additionalProperties: false` and a `required` list that together make "the row's key set is
 * exactly this set" the schema's own rule for the object; the closed vocabularies are the `enum`s it declares, on the row
 * itself (`facing`, `staminaBand`, `doing`) and on the witnessed-event item (`kind`). A member the schema does not
 * constrain beyond its type is not checked by this reader either - it does not belong to the contract half.
 */
const REQUIRED_MEMBERS = [...(definition.required ?? [])].sort();
const enumsOf = (properties) => {
  const enums = new Map();
  for (const [name, property] of Object.entries(properties ?? {}))
    if (Array.isArray(property.enum)) enums.set(name, property.enum);
  return enums;
};
const ROW_ENUMS = enumsOf(definition.properties);
const EVENT_KINDS = schema.$defs?.otherFarmerNpcEvent?.properties?.kind?.enum ?? [];

function rowRefusal(row) {
  const keys = Object.keys(row).sort();
  if (keys.length !== REQUIRED_MEMBERS.length || keys.some((key, index) => key !== REQUIRED_MEMBERS[index])) {
    const missing = REQUIRED_MEMBERS.filter((member) => !keys.includes(member));
    const extra = keys.filter((key) => !REQUIRED_MEMBERS.includes(key));
    return `key set differs (missing ${missing.join(",") || "none"} · extra ${extra.join(",") || "none"})`;
  }
  for (const [name, allowed] of ROW_ENUMS)
    if (!allowed.includes(row[name])) return `${name}=${JSON.stringify(row[name])} is outside ${allowed.join("/")}`;
  for (const event of Array.isArray(row.witnessedNpcEvents) ? row.witnessedNpcEvents : [])
    if (EVENT_KINDS.length > 0 && !EVENT_KINDS.includes(event?.kind))
      return `witnessedNpcEvents.kind=${JSON.stringify(event?.kind)} is outside ${EVENT_KINDS.join("/")}`;
  return null;
}

const entries = readFileSync(join(runRoot, "trace", "timeline.jsonl"), "utf8")
  .split("\n")
  .filter((line) => line.trim().length > 0)
  .map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      return null;
    }
  })
  .filter((entry) => entry !== null);

const snapshots = entries.filter((entry) => entry.type === "snapshot");
const withRows = snapshots.filter((entry) => (entry.payload?.otherFarmers ?? []).length > 0);
const omitted = snapshots.reduce((total, entry) => total + (entry.payload?.otherFarmersOmitted ?? 0), 0);

let rows = 0;
let admitted = 0;
const refused = [];
let lastRow = null;
for (const entry of withRows)
  for (const row of entry.payload.otherFarmers) {
    rows += 1;
    lastRow = row;
    const refusal = rowRefusal(row);
    if (refusal === null) admitted += 1;
    else if (refused.length < 3) refused.push({ row, refusal });
  }

process.stdout.write(
  `snapshots examined ${String(snapshots.length)} · carrying an other-farmer row ${String(withRows.length)} · ` +
    `rows ${String(rows)} · admitted ${String(admitted)} · omitted total ${String(omitted)}\n`,
);
if (rows === 0) {
  process.stdout.write(
    "live_round_other_farmers_not_measured: no snapshot carried another human on the companion's map, so the family's " +
      "row path was not exercised by this topology\n",
  );
  process.exit(2);
}

process.stdout.write(
  `members present: ${EDGE_ONLY_MEMBERS.map((member) => `${member}=${member in lastRow ? "yes" : "no"}`).join(" · ")}\n`,
);
for (const refusal of refused)
  process.stdout.write(`refused row: ${refusal.refusal} :: ${JSON.stringify(refusal.row).slice(0, 160)}\n`);
if (admitted !== rows)
  process.stdout.write(`live_round_rows_refused_by_the_wire: ${String(rows - admitted)} of ${String(rows)}\n`);
process.exitCode = admitted === rows ? 0 : 1;

/**
 * The `同伴动态` lines the MODEL was given.
 *
 * They are not in the timeline: the digest is composed into her prompt, so the one place it can be read is the surface
 * session transcript. Read from the largest one, because a run may hold several and the model's own turn is the longest.
 */
function modelFacingDigests() {
  const candidates = [];
  const walk = (directory) => {
    for (const name of readdirSync(directory)) {
      const path = join(directory, name);
      const stats = statSync(path);
      if (stats.isDirectory()) {
        if (name !== "node_modules") walk(path);
        continue;
      }
      if (name.endsWith(".jsonl") && path.includes("surface-sessions")) candidates.push({ path, size: stats.size });
    }
  };
  const runtimeRoot = join(runRoot, "runtime-root");
  if (statSync(runtimeRoot, { throwIfNoEntry: false }) === undefined) return [];
  walk(runtimeRoot);
  candidates.sort((left, right) => right.size - left.size);
  if (candidates.length === 0) return [];
  const text = readFileSync(candidates[0].path, "utf8");
  return [...text.matchAll(/同伴动态: [^"\\]{0,400}/gu)].map((match) => match[0]);
}

const digests = modelFacingDigests();
process.stdout.write(
  `model-facing \`同伴动态\` digests ${String(digests.length)}${digests.length > 0 ? ` · first: ${digests[0].slice(0, 160)}` : ""}\n`,
);

/**
 * What KIND one edge entry is, from the detail grammar `ObservationCompressor` prints.
 *
 * THE DIGEST NAMES A CHANGE BY ITS DETAIL, not by a kind word: an arrival is `@Farm(54,12)`, a departure is
 * `left Farm`, a map change is `->Town(12,4)`, an outfit is `hat none->草帽`, exertion is `stamina normal->low`,
 * a witnessed moment is `witness gift->Penny`, and `using_tool`/`sitting` stand alone as a doing. So the first
 * version of this reader looked for the literal words `appeared` / `departed` / `exertion` in the text and printed
 * nothing at all - a filter that describes the compressor's INTERNAL kind rather than the words it writes.
 *
 * The `label` of each group is the compressor's own (`EDGE_FIELD_GROUPS` in `observation-compressor.ts`), so a
 * member renamed there keeps printing the same word here.
 */
const EDGE_GRAMMAR = Object.freeze([
  Object.freeze({ kind: "departed", matches: (detail) => detail.startsWith("left ") }),
  Object.freeze({ kind: "appeared", matches: (detail) => detail.startsWith("@") }),
  Object.freeze({ kind: "location", matches: (detail) => detail.startsWith("->") }),
  Object.freeze({ kind: "emote", matches: (detail) => detail.startsWith("emote:") }),
  Object.freeze({ kind: "doing", matches: (detail) => /^(using_tool|sitting)@/u.test(detail) }),
  Object.freeze({
    kind: "outfit",
    matches: (detail) => /^(?:帽子|上衣|裤子|靴子|hat|shirt|pants|boots) /u.test(detail),
  }),
  Object.freeze({ kind: "exertion", matches: (detail) => /^(?:体力|stamina) /u.test(detail) }),
  Object.freeze({ kind: "social_witness", matches: (detail) => /^(?:目击|witness) /u.test(detail) }),
]);

/** Every `edges:` entry of one digest, split into its kind. */
function classifyDigest(digest) {
  const edgeText = /edges: ([^;]*)/u.exec(digest)?.[1] ?? "";
  const kinds = [];
  for (const entry of edgeText.split(";")) {
    // One entry is `{age} {actor} {detail}`. THE AGE IS SIGNED - `-0s` for an edge whose clock is level, `3s` for one
    // three seconds old - so the first version's `^-\\d+[smh]` left `3s MockPlayer ...` behind and every such entry fell
    // through as unclassified. Age and actor come off together: neither is part of the detail.
    const detail = entry
      .trim()
      .replace(/^-?\d+[smh] \S+ ?/u, "")
      .trim();
    if (detail.length === 0) continue;
    const grammar = EDGE_GRAMMAR.find((candidate) => candidate.matches(detail));
    kinds.push(grammar?.kind ?? `unclassified:${detail.slice(0, 40)}`);
  }
  return kinds;
}

const counts = new Map();
const unclassified = [];
for (const digest of digests)
  for (const kind of classifyDigest(digest)) {
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
    if (kind.startsWith("unclassified:") && unclassified.length < 3) unclassified.push(kind);
  }
const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
process.stdout.write(`edge entries examined ${String(total)}\n`);
// THE THREE `edge_diff_only` GROUPS ARE PRINTED EVEN AT ZERO: their absence is the invariant (a partner whose clothes
// and stamina band never crossed a boundary must not be narrated), so a zero is a reading, not a missing line.
for (const kind of ["appeared", "departed", "location", "emote", "doing", "outfit", "exertion", "social_witness"]) {
  const count = counts.get(kind) ?? 0;
  if (count > 0 || kind === "outfit" || kind === "exertion" || kind === "social_witness")
    process.stdout.write(`  ${kind}: ${String(count)} edge(s)\n`);
}
for (const kind of unclassified) process.stdout.write(`  ${kind}\n`);
if (total > 0 && [...counts.keys()].every((kind) => kind.startsWith("unclassified:")))
  process.stdout.write("live_round_edge_grammar_unreadable: every edge entry fell outside the declared grammar\n");
