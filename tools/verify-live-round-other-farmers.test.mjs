#!/usr/bin/env node
/**
 * The falsifier for `tools/verify-live-round-other-farmers.mjs`'s digest reading.
 *
 * Two things this fixes were found by reading a real round, and both are about the reader, not the product:
 *   * its first version looked for the literal words `appeared` / `departed` / `exertion` in the digest text, while the
 *     compressor writes `@Farm(54,12)` / `left Farm` / `stamina normal->low` - so every group printed zero;
 *   * the wire schema carried the family's six new members as properties but not as required, and the reader is what
 *     made that measurable (453 live rows, 453 refused by a contract the Host was stricter than).
 *
 * The cases below build a run root out of whole cloth: a timeline with one admitted row and a session transcript whose
 * `同伴动态` lines carry each grammar the compressor can print. What is measured is the reader's own classification.
 *
 * red-proof: inject  a digest line `edges: -0s Mika stamina normal->low` into a case's transcript with the grammar table's
 *   `exertion` entry removed -> the entry prints as `unclassified:stamina normal->low` and
 *   `live_round_edge_grammar_unreadable` is named (this suite).
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { repositoryRoot } from "../tools/lib/repository-root.mjs";

const REPOSITORY_ROOT = repositoryRoot(import.meta.url);
const TOOL = fileURLToPath(new URL("./verify-live-round-other-farmers.mjs", import.meta.url));
const SCHEMA = JSON.parse(readFileSync(join(REPOSITORY_ROOT, "protocol", "bridge-v1.schema.json"), "utf8"));

/** A row built from the schema's own required list, so the fixture cannot drift from the contract. */
function admittedRow() {
  const row = {};
  for (const member of SCHEMA.$defs.otherFarmer.required) {
    const property = SCHEMA.$defs.otherFarmer.properties[member];
    if (Array.isArray(property.enum)) row[member] = property.enum[0];
    else if (property.type === "integer") row[member] = 1;
    else if (property.type === "array") row[member] = [];
    else if (member === "witnessedNpcEvents") row[member] = [];
    else row[member] = "none";
  }
  return row;
}

/** One run root whose timeline and transcript carry exactly what a case wants read. */
function runRoot(t, { rows, digests }) {
  const root = mkdtempSync(join(tmpdir(), "live-round-reader-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "trace"), { recursive: true });
  const snapshots = rows.map((row, index) =>
    JSON.stringify({
      atMs: index * 1_000,
      type: "snapshot",
      payload: { location: "Farm", otherFarmers: [row], otherFarmersOmitted: 0 },
    }),
  );
  writeFileSync(join(root, "trace", "timeline.jsonl"), `${snapshots.join("\n")}\n`);
  const sessionDirectory = join(root, "runtime-root", "contexts", "c1", "surface-sessions", "game-1", "sessions");
  mkdirSync(sessionDirectory, { recursive: true });
  writeFileSync(
    join(sessionDirectory, "s1.jsonl"),
    `${digests.map((digest) => JSON.stringify({ type: "message", text: digest })).join("\n")}\n`,
  );
  return root;
}

const run = (root) => spawnSync(process.execPath, [TOOL, root], { encoding: "utf8" });

test("an admitted round reads every number the product actually printed", (t) => {
  const root = runRoot(t, {
    rows: [admittedRow(), admittedRow()],
    digests: [
      "同伴动态: edges: -0s MockPlayer @Farm(54,12); spans: MockPlayer@Farm(54,12) idle 0s",
      "同伴动态: edges: -0s MockPlayer left Farm",
      "同伴动态: edges: 3s MockPlayer stamina normal->low",
      "同伴动态: edges: 3s MockPlayer hat none->草帽; shirt none->经典背带裤",
      "同伴动态: edges: 4s MockPlayer witness gift->Penny",
      "同伴动态: edges: 5s MockPlayer ->Town(12,4)",
    ],
  });
  const result = run(root);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /rows 2 · admitted 2/u);
  assert.match(result.stdout, /appeared: 1 edge\(s\)/u);
  assert.match(result.stdout, /departed: 1 edge\(s\)/u);
  assert.match(result.stdout, /exertion: 1 edge\(s\)/u);
  assert.match(result.stdout, /outfit: 1 edge\(s\)/u);
  assert.match(result.stdout, /social_witness: 1 edge\(s\)/u);
  assert.match(result.stdout, /location: 1 edge\(s\)/u);
});

test("the three edge-only groups are printed even at zero, because the zero is the invariant", (t) => {
  const root = runRoot(t, {
    rows: [admittedRow()],
    digests: ["同伴动态: edges: -0s MockPlayer @Farm(54,12)"],
  });
  const result = run(root);
  assert.match(result.stdout, /outfit: 0 edge\(s\)/u);
  assert.match(result.stdout, /exertion: 0 edge\(s\)/u);
  assert.match(result.stdout, /social_witness: 0 edge\(s\)/u);
});

test("a row the contract refuses is named, with the missing members", (t) => {
  const row = admittedRow();
  delete row.staminaBand;
  const root = runRoot(t, { rows: [row], digests: [] });
  const result = run(root);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stdout, /key set differs \(missing staminaBand/u);
  assert.match(result.stdout, /live_round_rows_refused_by_the_wire: 1 of 1/u);
});

test("a round with no other-farmer row is not_measured, never a pass", (t) => {
  const root = runRoot(t, { rows: [], digests: [] });
  const result = run(root);
  assert.equal(result.status, 2, result.stdout);
  assert.match(result.stdout, /live_round_other_farmers_not_measured/u);
});
