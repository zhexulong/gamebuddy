/**
 * The falsifiers for `check-observation-edge-contract.mjs`.
 *
 * Every behavioural case hands the gate a COPY of the real compressor with one guard removed, so the matrix is measured
 * against a module whose defect is the only difference from the shipped one - the declarations, the rows and the cases stay
 * the gate's own. The claims under test:
 *
 *   1. THE TREE PASSES, with the population derived from the policy's `edge_diff_only` members and the compressor's own
 *      group declaration, in both directions.
 *   2. A CLASSIFIED FIELD WITH NO DETECTOR IS NAMED (`missing_edge_detector:<field>`), so "the field is edge-only" and "the
 *      field reaches the turn" cannot drift apart.
 *   3. A DETECTOR ON A PER-TURN FIELD IS NAMED (`edge_detector_watches_an_unclassified_field:<field>`).
 *   4. FIRST SIGHT IS A BASELINE, and removing that guard is red: the copied module reports `undefined -> 草帽` on the
 *      first frame, which is exactly the hallucination the guard prevents.
 *   5. DELIVERY CLEARS THE QUEUE, and a no-op `markTurnDelivered` is red.
 *
 * red-proof: inject  the `exertion` group deleted from the real `EDGE_FIELD_GROUPS` -> `missing_edge_detector:staminaBand`
 *   (this suite)
 * red-proof: inject  the first-sight guard (and the absent-value half of the transition test) deleted in a copied
 *   compressor -> `edge_emitted_on_first_sight:<field>` for every field of the copying group (this suite)
 * red-proof: inject  `markTurnDelivered()` left as a no-op in a copied compressor -> `edge_survived_delivery:<field>` and
 *   `edge_repeated_after_delivery:<field>` (this suite)
 */
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { auditObservationEdgeContract } from "./check-observation-edge-contract.mjs";
import {
  BASE_EDGE_KINDS,
  EDGE_FIELD_GROUPS,
  EDGE_KINDS,
  createObservationCompressor,
} from "../../host/src/observation-compressor.ts";
import { membersInSlot } from "../../host/src/player-state-policy.ts";

const COMPRESSOR = new URL("../../host/src/observation-compressor.ts", import.meta.url);

/**
 * A copy of the real compressor with `edits` applied, imported as a module.
 *
 * The file's only import is `import type { Snapshot }`, which type stripping erases, so the copy is a module on its own -
 * which is what lets a case drive the SHIPPED algorithm minus one guard rather than a mock of it.
 */
async function copiedCompressor(t, edits) {
  const directory = mkdtempSync(join(tmpdir(), "observation-edge-contract-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const target = join(directory, "observation-compressor.ts");
  copyFileSync(COMPRESSOR, target);
  let source = readFileSync(target, "utf8");
  for (const [from, to] of edits) {
    assert.ok(source.includes(from), `the copy no longer contains the text this case edits: ${from}`);
    source = source.replace(from, to);
  }
  writeFileSync(target, source);
  return import(pathToFileURL(target).href);
}

const codes = (reading) => reading.violations.map((violation) => violation.code);

test("the real tree passes, and the population is derived from the policy and the compressor", () => {
  const reading = auditObservationEdgeContract();
  assert.equal(reading.status, "passed", `findings: ${codes(reading).join(", ")}`);
  assert.deepEqual(reading.violations, []);
  assert.equal(
    reading.examined.fields,
    membersInSlot("edge_diff_only").length,
    "every `edge_diff_only` member is in the population",
  );
  assert.deepEqual(
    reading.groups.map((group) => group.kind).sort(),
    EDGE_FIELD_GROUPS.map((group) => group.kind).sort(),
    "every declared group was driven",
  );
  assert.equal(reading.examined.baseKinds, BASE_EDGE_KINDS.length, "the base edge kinds are declared and counted");
  assert.deepEqual(
    [...EDGE_KINDS].sort(),
    [...BASE_EDGE_KINDS, ...EDGE_FIELD_GROUPS.map((group) => group.kind)].sort(),
    "`EDGE_KINDS` is the base set plus every group kind",
  );
});

test("a classified field with no detector is named", () => {
  const groups = EDGE_FIELD_GROUPS.filter((group) => group.kind !== "exertion");
  const reading = auditObservationEdgeContract({ groups, kinds: EDGE_KINDS });
  assert.ok(codes(reading).includes("missing_edge_detector:staminaBand"), codes(reading).join(", "));
});

test("a detector on a per-turn field is named", () => {
  const groups = [
    ...EDGE_FIELD_GROUPS,
    Object.freeze({ kind: "location", mode: "transition", fields: Object.freeze([{ field: "x", label: "x" }]) }),
  ];
  const reading = auditObservationEdgeContract({ groups, kinds: [...EDGE_KINDS, "location"] });
  assert.ok(codes(reading).includes("edge_detector_watches_an_unclassified_field:x"), codes(reading).join(", "));
});

test("first sight is a baseline, and removing that guard reports a hallucinated change", async (t) => {
  const copied = await copiedCompressor(t, [
    [
      "    if (prev === undefined) return;\n",
      "    if (prev === undefined) prev = { ...next, values: {}, events: [] };\n",
    ],
    [
      "if (before === undefined || after === undefined || before === after) continue;",
      "if (after === undefined || before === after) continue;",
    ],
  ]);
  const reading = auditObservationEdgeContract({
    compressorFactory: copied.createObservationCompressor,
    groups: copied.EDGE_FIELD_GROUPS,
    kinds: copied.EDGE_KINDS,
  });
  for (const field of ["hatDisplayName", "shirtDisplayName", "pantsDisplayName", "bootsDisplayName", "staminaBand"])
    assert.ok(
      codes(reading).includes(`edge_emitted_on_first_sight:${field}`),
      `${field}: ${codes(reading).join(", ")}`,
    );
  // The shipped module still passes, so the case is about the copied guard and not about the matrix.
  assert.equal(auditObservationEdgeContract().status, "passed");
});

test("delivery clears the queue, and a no-op markTurnDelivered is reported", async (t) => {
  const copied = await copiedCompressor(t, [["      pendingEdges.length = 0;\n", "      void pendingEdges;\n"]]);
  const reading = auditObservationEdgeContract({
    compressorFactory: copied.createObservationCompressor,
    groups: copied.EDGE_FIELD_GROUPS,
    kinds: copied.EDGE_KINDS,
  });
  assert.ok(codes(reading).includes("edge_survived_delivery:staminaBand"), codes(reading).join(", "));
});

test("a frame that changes everything stays inside the queue and the digest bounds", () => {
  const compressor = createObservationCompressor();
  const row = {
    location: "Farm",
    x: 3,
    y: 4,
    name: "Mika",
    facing: "down",
    heldQualifiedItemId: "none",
    heldDisplayName: "none",
    doing: "idle",
    emote: "none",
    hatDisplayName: "alpha",
    shirtDisplayName: "alpha",
    pantsDisplayName: "alpha",
    bootsDisplayName: "alpha",
    staminaBand: "normal",
    witnessedNpcEvents: [],
  };
  compressor.observeSnapshot({ revision: 1, location: "Farm", tile: { x: 1, y: 1 }, otherFarmers: [row] }, 1_000);
  for (let revision = 2; revision < 12; revision += 1)
    compressor.observeSnapshot(
      {
        revision,
        location: "Farm",
        tile: { x: 1, y: 1 },
        otherFarmers: [
          {
            ...row,
            hatDisplayName: "beta",
            shirtDisplayName: "beta",
            pantsDisplayName: "beta",
            bootsDisplayName: "beta",
            staminaBand: "exhausted",
            witnessedNpcEvents: [{ npcName: "Penny", kind: "gift" }],
          },
        ],
      },
      1_000 + revision * 1_000,
    );
  assert.ok(compressor.pendingEdgeCount <= 6, `bounded queue: ${String(compressor.pendingEdgeCount)}`);
  assert.ok(Buffer.byteLength(compressor.formatDigest(20_000), "utf8") <= 450, "bounded digest");
});
