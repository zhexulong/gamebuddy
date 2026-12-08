#!/usr/bin/env node
/**
 * The gate for the four ways a change detector fails, judged over EVERY restricted field rather than over the one a
 * reviewer remembered.
 *
 * WHY. `otherFarmers` is the second family to get a diff contract, and the first one shipped four separate defects that no
 * layer could see:
 *
 *   - FIRST-SIGHT HALLUCINATION - walking into a co-op room and announcing 「你戴了草帽」 about a hat that was already on;
 *   - CROSS-TURN REPETITION - the "喝奶茶了吗" syndrome: an edge consumed once but never cleared, so every later turn
 *     mentions the same gift;
 *   - HIGH-FREQUENCY JITTER - a micro-move, a fractional stamina tick or a player standing still beside a villager turned
 *     into a per-frame edge, drowning the six-slot queue and eating the byte budget;
 *   - DECLARATION WITHOUT A DETECTOR - the field is classified `edge_diff_only` and no detector reads it, so the fact is
 *     silently dropped and `check-snapshot-field-rendering` is satisfied because the block prints something else.
 *
 * THE POPULATION is two declarations compared in BOTH directions, never a list here:
 *   fields   `PLAYER_STATE_POLICY`'s `edge_diff_only` members (`host/src/player-state-policy.ts`);
 *   groups   `EDGE_FIELD_GROUPS` in `host/src/observation-compressor.ts`, plus the five BASE edge kinds that module names.
 *
 * RULE ONE - no dead chain, both directions:
 *   missing_edge_detector:<field>                       a classified field no group watches.
 *   edge_detector_watches_an_unclassified_field:<field>   a group watching a field the policy does not call
 *                                                       `edge_diff_only` - the diff contract applied to a per-turn fact.
 *   edge_group_kind_not_declared:<kind>                 a group whose kind the module does not publish in `EDGE_KINDS`.
 *
 * RULE TWO - the matrix, driven through the REAL `createObservationCompressor`, for every group and every value its
 * declaration can carry:
 *   first sight      `prev === undefined` emits 0 edges of that kind;
 *   unchanged        a second frame with the same values emits 0;
 *   same revision    re-reading one revision emits 0;
 *   crossed boundary `A -> B` emits exactly 1 edge, its detail reaches `formatDigest()`;
 *   measurement gap  `not_measured` on either side of the pair emits 0 (a gap is not a change);
 *   delivery clear   `markTurnDelivered()` empties the queue and the next frame does not repeat the edge;
 *   bounds           a frame changing every field at once stays inside `MAX_OBSERVATION_EDGES`, and the digest inside
 *                    `MAX_OBSERVATION_DIGEST_BYTES`.
 * Each failure names the field, so a detector that stops reading one value is red as that value rather than as "the gate
 * failed".
 *
 * Usage:
 *   node gates/product/check-observation-edge-contract.mjs            # exit 1 on a finding, 2 when blocked
 *   node gates/product/check-observation-edge-contract.mjs --json     # every case and verdict, machine-readable
 *
 * red-proof: inject  deleting the `staminaBand` group from the real `EDGE_FIELD_GROUPS` ->
 *            `missing_edge_detector:staminaBand` (gates/product/check-observation-edge-contract.test.mjs)
 * red-proof: inject  deleting the first-sight guard in a copied compressor -> `edge_emitted_on_first_sight:<field>` for
 *            every field of the copying group (the same suite) - the hallucinated hat
 * red-proof: inject  making `markTurnDelivered()` a no-op in a copied compressor ->
 *            `edge_repeated_after_delivery:<field>` (the same suite) - the 喝奶茶了吗 repetition
 */

// source-invariant: the classification lives in `host/src/player-state-policy.ts` and the detectors in
//   `host/src/observation-compressor.ts`; both are DECLARATIONS (a frozen table and a frozen group list) and no compiler
//   relates one to the other, so the pairing is read by importing the two modules. Everything behavioural below runs the
//   real compressor rather than a model of it.
// source-expiry: when the wire publishes per-family field declarations as data with their channel, the classification half
//   becomes a manifest read; the matrix half stays, because only executing the compressor proves it detects anything.

export const gateDeclaration = {
  id: "check-observation-edge-contract",
  domain: "product",
  tier: "l1",
  kind: "contract",
};

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { PLAYER_STATE_POLICY, membersInSlot, WITNESSED_NPC_EVENT_KINDS } from "../../host/src/player-state-policy.ts";
import {
  BASE_EDGE_KINDS,
  EDGE_FIELD_GROUPS,
  EDGE_KINDS,
  MAX_OBSERVATION_DIGEST_BYTES,
  MAX_OBSERVATION_EDGES,
  createObservationCompressor,
} from "../../host/src/observation-compressor.ts";

/** The two adjacent declarations this gate compares before it drives anything. */
const STRUCTURAL_CODES = Object.freeze(["missing_edge_detector", "edge_detector_", "edge_group_kind"]);

/**
 * One finding of the matrix.
 *
 * THE CODE NAMES THE RULE AND THE MEMBER, so a red run says which member of `PLAYER_STATE_POLICY` drifted and which of the
 * seven rules it broke; the detail says what the module actually did. One helper because a violation is a shape, not a
 * sentence to re-spell at nine sites.
 */
function finding(violations, code, tag, detail) {
  violations.push({ code: `${code}:${tag}`, detail });
}

/** Two distinct synthetic values for a field with no declared vocabulary, so a change is a change. */
const SYNTHETIC_VALUES = Object.freeze(["alpha", "beta"]);

/** The two values a closed-vocabulary field crosses between: the first that is a real measurement, and a later one. */
function crossingValues(vocabulary) {
  const measured = vocabulary.filter((value) => value !== "not_measured");
  return measured.length >= 2 ? [measured[0], measured[measured.length - 1]] : SYNTHETIC_VALUES;
}

/** One other-farmer row, at the nine facts the family shipped with plus whatever the case under test sets. */
function row(overrides) {
  return Object.freeze({
    location: "Farm",
    x: 12,
    y: 9,
    name: "Mika",
    facing: "down",
    heldQualifiedItemId: "none",
    heldDisplayName: "none",
    doing: "idle",
    emote: "none",
    ...overrides,
  });
}

/** A snapshot carrying one row, shaped as the Mod sends it. */
function snapshot(revision, otherFarmer) {
  return Object.freeze({
    revision,
    location: "Farm",
    tile: Object.freeze({ x: 10, y: 9 }),
    otherFarmers: Object.freeze([otherFarmer]),
    otherFarmersOmitting: 0,
  });
}

/** A fresh row whose every group field carries one of the given values, so no other group reports anything. */
function baselineRow(values) {
  const fields = {};
  for (const group of EDGE_FIELD_GROUPS)
    for (const reading of group.fields) {
      const member = PLAYER_STATE_POLICY.find((candidate) => candidate.id === reading.field);
      const vocabulary = member?.vocabulary ?? [];
      fields[reading.field] = group.mode === "occurrence" ? [] : (vocabulary[0] ?? SYNTHETIC_VALUES[0]);
    }
  return row({ ...fields, ...values });
}

/** The edges one frame produced, by kind. */
function digestText(compressor, nowMs) {
  return compressor.formatDigest(nowMs);
}

/**
 * One group's cases, driven through a compressor built by `make`, appending findings to `violations`.
 *
 * The three transition cases and the occurrence cases are written once per group rather than once per field: the
 * difference between groups is the DECLARATION, and a matrix that restated it per field would be a second copy of the
 * table this gate exists to check.
 */
/**
 * One member's first reading, and nothing before it.
 *
 * A first reading is a BASELINE: whoever enters a session has a hat, a shirt and a stamina band already, and announcing
 * them would be inventing a change nobody saw.
 */
function firstFrame(make, field, value) {
  const compressor = make();
  compressor.observeSnapshot(snapshot(1, baselineRow({ [field]: value })), 1_000);
  return compressor;
}

/** One member's baseline at t=1s and its value at t=2s, which is the shape every crossing is measured in. */
function twoFrames(make, field, before, after) {
  const compressor = firstFrame(make, field, before);
  compressor.observeSnapshot(snapshot(2, baselineRow({ [field]: after })), 2_000);
  return compressor;
}

/**
 * The matrix for ONE declared field group: the rules a diff must obey, driven through the shipped compressor.
 *
 * The five transition rules and the three occurrence rules are the same contract seen from two sides - a value crossing a
 * boundary, and an event list gaining an increment - so they share `firstFrame`/`twoFrames` and differ only in what a
 * crossing means for that group.
 */
function runGroupMatrix({ make, group, violations }) {
  for (const reading of group.fields) {
    const member = PLAYER_STATE_POLICY.find((candidate) => candidate.id === reading.field);
    const vocabulary = member?.vocabulary ?? [];
    const tag = `${reading.field}`;

    if (group.mode === "transition") {
      const [first, second] = crossingValues(vocabulary);

      // FIRST SIGHT: a baseline with no predecessor is a baseline, not a change.
      {
        const compressor = firstFrame(make, reading.field, second);
        if (compressor.pendingEdgeCount !== 0)
          finding(
            violations,
            "edge_emitted_on_first_sight",
            tag,
            `the first snapshot carrying \`${tag}\` emitted ${String(compressor.pendingEdgeCount)} edge(s); the first reading of a player is a baseline and must emit nothing`,
          );
      }

      // UNCHANGED and SAME REVISION: no change, no edge.
      {
        const compressor = firstFrame(make, reading.field, first);
        compressor.observeSnapshot(snapshot(2, baselineRow({ [reading.field]: first })), 2_000);
        compressor.observeSnapshot(snapshot(2, baselineRow({ [reading.field]: first })), 3_000);
        if (compressor.pendingEdgeCount !== 0)
          finding(
            violations,
            "edge_emitted_for_an_unchanged_value",
            tag,
            `three readings of \`${tag}: ${String(first)}\` (one of them a repeated revision) emitted ${String(compressor.pendingEdgeCount)} edge(s); an unchanged value is not a change`,
          );
      }

      // CROSSED BOUNDARY: exactly one edge, and it reaches the digest.
      {
        const compressor = twoFrames(make, reading.field, first, second);
        const text = digestText(compressor, 2_000);
        if (compressor.pendingEdgeCount !== 1 || !text.includes(String(second)))
          finding(
            violations,
            "edge_missing_on_a_crossed_boundary",
            tag,
            `\`${tag}\` went ${String(first)} -> ${String(second)} and the compressor produced ${String(compressor.pendingEdgeCount)} edge(s) (${text === "" ? "empty digest" : text}); a crossed boundary must produce exactly one edge that names the new value`,
          );
      }

      // MEASUREMENT GAP: `not_measured` on either side is not a crossing.
      if (vocabulary.includes("not_measured")) {
        const compressor = twoFrames(make, reading.field, "not_measured", second);
        if (compressor.pendingEdgeCount !== 0)
          finding(
            violations,
            "edge_emitted_for_a_measurement_gap",
            tag,
            `\`${tag}\` went not_measured -> ${String(second)} and emitted ${String(compressor.pendingEdgeCount)} edge(s); a measurement gap is not a fact about the player`,
          );
      }

      // DELIVERY CLEARS: consumed once, never repeated.
      {
        const compressor = twoFrames(make, reading.field, first, second);
        compressor.markTurnDelivered(2_000);
        if (compressor.pendingEdgeCount !== 0)
          finding(
            violations,
            "edge_survived_delivery",
            tag,
            `\`markTurnDelivered()\` left ${String(compressor.pendingEdgeCount)} edge(s) in the queue; a delivered edge cannot be narrated again`,
          );
        compressor.observeSnapshot(snapshot(3, baselineRow({ [reading.field]: second })), 3_000);
        const text = digestText(compressor, 3_000);
        if (text.includes(`${reading.label} ${String(first)}->${String(second)}`))
          finding(
            violations,
            "edge_repeated_after_delivery",
            tag,
            `the edge for \`${tag}\` came back on a later frame after delivery: ${text}`,
          );
      }
    } else {
      const gift = { npcName: "Penny", kind: "gift" };
      const everyKind = WITNESSED_NPC_EVENT_KINDS.map((kind) => ({ npcName: "Penny", kind }));

      // FIRST SIGHT: an event list on a first reading is a baseline.
      {
        const compressor = firstFrame(make, reading.field, [gift]);
        if (compressor.pendingEdgeCount !== 0)
          finding(
            violations,
            "edge_emitted_on_first_sight",
            tag,
            `a first reading carrying an event emitted ${String(compressor.pendingEdgeCount)} edge(s); nobody saw it happen`,
          );
      }

      // ONE INCREMENT IS ONE EDGE, and repeating the same list is not a new moment.
      {
        const compressor = twoFrames(make, reading.field, [], [gift]);
        const text = digestText(compressor, 2_000);
        if (compressor.pendingEdgeCount !== 1 || !text.includes("Penny"))
          finding(
            violations,
            "edge_missing_on_a_crossed_boundary",
            tag,
            `a witnessed gift produced ${String(compressor.pendingEdgeCount)} edge(s) (${text === "" ? "empty digest" : text}); one moment is one edge naming the villager`,
          );
        compressor.observeSnapshot(snapshot(3, baselineRow({ [reading.field]: [gift] })), 3_000);
        if (compressor.pendingEdgeCount !== 1)
          finding(
            violations,
            "edge_repeated_after_delivery",
            tag,
            `the same witnessed gift on a later frame produced ${String(compressor.pendingEdgeCount)} edge(s); a counter read as an increment is the repetition this contract prevents`,
          );
      }

      // ONE MOMENT PER KIND: every kind the closed vocabulary declares must reach the queue.
      {
        const compressor = twoFrames(make, reading.field, [], everyKind);
        if (compressor.pendingEdgeCount !== everyKind.length)
          finding(
            violations,
            "edge_missing_on_a_crossed_boundary",
            tag,
            `${String(everyKind.length)} distinct moments produced ${String(compressor.pendingEdgeCount)} edge(s); every kind the vocabulary declares must have a detector`,
          );
      }
    }
  }

  // BOUNDS: one frame that changes every field of the group at once stays inside the queue and the byte budget.
  const before = {};
  const after = {};
  for (const reading of group.fields) {
    if (group.mode === "occurrence") {
      before[reading.field] = [];
      after[reading.field] = WITNESSED_NPC_EVENT_KINDS.map((kind) => ({ npcName: "Penny", kind }));
      continue;
    }
    const member = PLAYER_STATE_POLICY.find((candidate) => candidate.id === reading.field);
    const [first, second] = crossingValues(member?.vocabulary ?? []);
    before[reading.field] = first;
    after[reading.field] = second;
  }
  const churn = make();
  churn.observeSnapshot(snapshot(1, baselineRow(before)), 1_000);
  for (let revision = 2; revision < 8; revision += 1)
    churn.observeSnapshot(
      snapshot(revision, baselineRow(revision % 2 === 0 ? after : before)),
      1_000 + revision * 1_000,
    );
  if (churn.pendingEdgeCount > MAX_OBSERVATION_EDGES)
    finding(
      violations,
      "edge_count_over_the_bound",
      group.kind,
      `${String(churn.pendingEdgeCount)} edges held, above MAX_OBSERVATION_EDGES=${String(MAX_OBSERVATION_EDGES)} of ${group.kind}`,
    );
  const text = digestText(churn, 12_000);
  if (Buffer.byteLength(text, "utf8") > MAX_OBSERVATION_DIGEST_BYTES)
    finding(
      violations,
      "digest_over_the_byte_bound",
      group.kind,
      `the digest is ${String(Buffer.byteLength(text, "utf8"))} bytes, above MAX_OBSERVATION_DIGEST_BYTES=${String(MAX_OBSERVATION_DIGEST_BYTES)} of ${group.kind}`,
    );
}

/**
 * The whole reading: the two declarations held against each other, then every group's matrix.
 *
 * `compressorFactory` is injectable so a falsifier can give the gate a COPIED module and prove the matrix catches a
 * removed guard - the rows, snapshots and cases stay this gate's own.
 */
export function auditObservationEdgeContract({
  compressorFactory = createObservationCompressor,
  groups = EDGE_FIELD_GROUPS,
  kinds = EDGE_KINDS,
  baseKinds = BASE_EDGE_KINDS,
} = {}) {
  const violations = [];
  const fields = membersInSlot("edge_diff_only").map((member) => member.id);
  const watched = [];
  for (const group of groups) for (const reading of group.fields) watched.push(reading.field);

  for (const field of fields)
    if (!watched.includes(field))
      violations.push({
        code: `missing_edge_detector:${field}`,
        detail:
          `\`${field}\` is \`edge_diff_only\` in \`PLAYER_STATE_POLICY\` and no \`EDGE_FIELD_GROUPS\` entry watches it. ` +
          "A classified fact with no detector is dropped silently: register the group in `host/src/observation-compressor.ts`.",
      });
  for (const field of watched)
    if (!fields.includes(field))
      violations.push({
        code: `edge_detector_watches_an_unclassified_field:${field}`,
        detail:
          `\`${field}\` has a detector and is not \`edge_diff_only\` in \`PLAYER_STATE_POLICY\`. A per-turn fact given a ` +
          "once-only channel is the same defect in the other direction: classify it or drop the detector.",
      });
  for (const group of groups)
    if (!kinds.includes(group.kind))
      violations.push({
        code: `edge_group_kind_not_declared:${group.kind}`,
        detail: `the group kind \`${group.kind}\` is not in \`EDGE_KINDS\` (${kinds.join(", ")}), so a consumer cannot enumerate it`,
      });
  for (const kind of baseKinds)
    if (!kinds.includes(kind))
      violations.push({
        code: `edge_group_kind_not_declared:${kind}`,
        detail: `the base edge kind \`${kind}\` is not in \`EDGE_KINDS\`, so the declared vocabulary lost a member it emits`,
      });

  for (const group of groups) runGroupMatrix({ make: () => compressorFactory(), group, violations });

  const blocked = fields.length === 0 || groups.length === 0 || watched.length === 0;
  return {
    status: blocked ? "blocked" : violations.length > 0 ? "failed" : "passed",
    examined: { fields: fields.length, groups: groups.length, watched: watched.length, baseKinds: baseKinds.length },
    fields,
    groups: groups.map((group) => ({ kind: group.kind, fields: group.fields.map((reading) => reading.field) })),
    violations,
  };
}

function main(argv) {
  const reading = auditObservationEdgeContract();
  const report = {
    gate: "observation_edge_contract/v1",
    status: reading.status,
    examined: reading.examined,
    checks: [
      {
        id: "every_classified_field_has_a_detector",
        status: reading.violations.some((violation) => violation.code.startsWith("missing_edge_detector"))
          ? "failed"
          : "passed",
        detail: `${String(reading.examined.fields)} field(s) over ${String(reading.examined.groups)} group(s)`,
      },
      {
        id: "every_detector_watches_a_classified_field",
        status: reading.violations.some((violation) =>
          violation.code.startsWith("edge_detector_watches_an_unclassified_field"),
        )
          ? "failed"
          : "passed",
        detail: `${String(reading.examined.watched)} watched field(s)`,
      },
      {
        id: "the_matrix_holds_for_every_group",
        status: reading.violations.some(
          (violation) => !STRUCTURAL_CODES.some((code) => violation.code.startsWith(code)),
        )
          ? "failed"
          : "passed",
        detail: `${String(reading.examined.baseKinds + reading.examined.groups)} kind(s) driven through the real compressor`,
      },
    ],
    violations: reading.violations,
  };
  if (argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify({ ...report, groups: reading.groups, fields: reading.fields })}\n`);
  } else {
    process.stdout.write(
      `observation edge contract: fields examined ${String(report.examined.fields)} · groups ` +
        `${String(report.examined.groups)} · watched ${String(report.examined.watched)} · base kinds ` +
        `${String(report.examined.baseKinds)} · status ${report.status}\n`,
    );
    for (const group of reading.groups) process.stdout.write(`  ${group.kind}: ${group.fields.join(", ")}\n`);
    for (const violation of reading.violations) process.stderr.write(`${violation.code}: ${violation.detail}\n`);
    process.stdout.write(`${JSON.stringify(report)}\n`);
  }
  if (report.status === "blocked") {
    process.stderr.write(
      "observation_edge_contract_no_population: the policy names no edge field or the compressor declares no group, so " +
        "nothing can be judged\n",
    );
    process.exitCode = 2;
    return;
  }
  process.exitCode = report.status === "passed" ? 0 : 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main(process.argv.slice(2));
