#!/usr/bin/env node
/**
 * `node tools/verify-live-round-other-farmers.mjs <runRoot>` — what a LIVE round's other-farmer rows look like, read back
 * through the Host's own family admission.
 *
 * WHY THIS EXISTS. A live round's timeline is the MOD's own reading of the world; the Host is what decides whether a row
 * is admissible, and a row it refuses never reaches the model. So the deliverable of a round is not "the run finished" but
 * "these N rows were published, and the Host's own predicate admitted all of them". The predicate is imported, not
 * re-implemented: `SNAPSHOT_FAMILY_RULES` is the very rule `local-stardew-bridge` applies to every frame.
 *
 * WHAT IT PRINTS, and what each number means:
 *   snapshots examined                  every `type: snapshot` entry in `<runRoot>/trace/timeline.jsonl`
 *   carrying an other-farmer row        snapshots where the companion had another human on her own map
 *   rows / admitted                     each row through `SNAPSHOT_FAMILY_RULES`'s `otherFarmers` predicate
 *   omitted total                       `otherFarmersOmitted` across the run: humans in the world and not on this map
 *   members present                     which of the family's six `edge_diff_only` members the live rows carried
 *   digest edges seen                   the `同伴动态` lines the model was actually given, by kind
 *
 * A round that published no row is REPORTED as `not_measured` (exit 2), never as a pass: a topology where the two bodies
 * never share a map proves nothing about the family.
 *
 * red-proof: inject  a live row with `staminaBand` removed (or any member of the family's exact key set) -> the Host
 *                    predicate refuses it, `refused` counts it, the offending row is printed, and the exit code is 1.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { SNAPSHOT_FAMILY_RULES } from "../host/dist-test/protocol.js";

/** The six members this family added for the perception diff, in the order the policy declares them. */
const EDGE_ONLY_MEMBERS = Object.freeze([
  "hatDisplayName",
  "shirtDisplayName",
  "pantsDisplayName",
  "bootsDisplayName",
  "staminaBand",
  "witnessedNpcEvents",
]);

const runRoot = process.argv[2];
if (runRoot === undefined) {
  process.stderr.write("usage: node tools/verify-live-round-other-farmers.mjs <runRoot>\n");
  process.exit(64);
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

const rule = SNAPSHOT_FAMILY_RULES.find((candidate) => candidate.field === "otherFarmers");
if (rule === undefined) {
  process.stderr.write("live_round_no_family_rule: SNAPSHOT_FAMILY_RULES declares no otherFarmers predicate\n");
  process.exit(2);
}

let rows = 0;
let admitted = 0;
const refused = [];
let lastRow = null;
for (const entry of withRows)
  for (const row of entry.payload.otherFarmers) {
    rows += 1;
    lastRow = row;
    if (rule.accepts(row)) admitted += 1;
    else if (refused.length < 3) refused.push(row);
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
  process.exitCode = 2;
} else {
  process.stdout.write(
    `members present: ${EDGE_ONLY_MEMBERS.map((member) => `${member}=${member in lastRow ? "yes" : "no"}`).join(" · ")}\n`,
  );
  for (const row of refused) process.stdout.write(`refused row: ${JSON.stringify(row).slice(0, 200)}\n`);
  if (admitted !== rows)
    process.stdout.write(`live_round_rows_refused_by_host: ${String(rows - admitted)} of ${String(rows)} row(s)\n`);
  process.exitCode = admitted === rows ? 0 : 1;
}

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
  if (!existsSync(runtimeRoot)) return [];
  walk(runtimeRoot);
  candidates.sort((left, right) => right.size - left.size);
  if (candidates.length === 0) return [];
  const text = readFileSync(candidates[0].path, "utf8");
  return [...text.matchAll(/同伴动态: [^"\\]{0,400}/gu)].map((match) => match[0]);
}

const liveDigests = modelFacingDigests();
process.stdout.write(
  `model-facing \`同伴动态\` digests ${String(liveDigests.length)}${liveDigests.length > 0 ? ` · first: ${liveDigests[0].slice(0, 160)}` : ""}\n`,
);
const kinds = ["appeared", "departed", "location", "emote", "doing", "outfit", "exertion", "social_witness"];
for (const kind of kinds) {
  const seen = liveDigests.filter(
    (text) => text.includes(kind) || (kind === "outfit" && /hat|shirt|pants|boots/u.test(text)),
  );
  if (seen.length > 0) process.stdout.write(`  ${kind}: ${String(seen.length)} line(s)\n`);
}
