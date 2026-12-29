import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";

/**
 * THE TWO HOST MODULES THIS REPLAY READS ARE COMPILED AND DISPOSABLE, so neither of them is a static import.
 *
 * `protocol.js` and `strict-bridge-json.js` are `pnpm --dir host build:test` output, written into `host/dist-test`, and a
 * checkout that never ran that build has neither. Imported at module top level their absence was
 * `ERR_MODULE_NOT_FOUND` - a message that names a FILE and reads as a missing file rather than a missing fact - and an
 * artifact older than the `host/src` it claims to be was followed in silence. So both are probed before the first frame
 * is built and read where the replay reads them, and the refusal names what the replay cannot state without them.
 */
const BRIDGE_PROTOCOL = "../host/dist-test/extensions/stardew/bridge/protocol.js";
const STRICT_BRIDGE_JSON = "../host/dist-test/strict-bridge-json.js";
const HOST_ARTIFACT_ABSENT = "host_dist_test_artifact_absent: run pnpm --dir host build:test";
const REPLAY_FACT = "the bridge envelope, its validator and the strict frame parse this replay reads frames with";
const requireFromHere = createRequire(import.meta.url);
for (const artifact of [BRIDGE_PROTOCOL, STRICT_BRIDGE_JSON])
  if (!existsSync(new URL(artifact, import.meta.url)))
    throw new Error(`${HOST_ARTIFACT_ABSENT} (asked for ${REPLAY_FACT})`);
const { newEnvelope, validateBridgeMessage } = requireFromHere(BRIDGE_PROTOCOL);
const { parseStrictBridgeJson } = requireFromHere(STRICT_BRIDGE_JSON);

const scope = {
  integrationId: "stardew",
  saveId: "save_01",
  worldId: "world_01",
  playerId: "player_01",
  companionId: "companion_01",
};
const now = Date.now();
const ref = `dr1_${"A".repeat(22)}`;

function frame(type, payload, correlationId = `corr_${randomUUID().replaceAll("-", "")}`) {
  return newEnvelope(type, scope, payload, correlationId, now);
}

const request = frame("navigation_read_request", {
  operation: "find_destination",
  args: { query: "mine" },
});
const resolved = frame(
  "navigation_read_result",
  {
    status: "resolved",
    reason: "exact_current_locale",
    destination: { kind: "ref", ref },
  },
  request.correlationId,
);
const candidates = frame(
  "navigation_read_result",
  {
    status: "candidates",
    reason: "fuzzy_match",
    candidates: [{ label: "Mines", selector: { kind: "label", label: "Mines" } }],
  },
  request.correlationId,
);

for (const value of [request, resolved, candidates]) {
  const parsed = parseStrictBridgeJson(JSON.stringify(value));
  assert.equal(validateBridgeMessage(parsed, scope, now), null);
}
for (const payload of [resolved.payload, candidates.payload]) {
  assert.equal("query" in payload, false);
  assert.equal("score" in payload, false);
  assert.equal("threshold" in payload, false);
  assert.equal("executionId" in payload, false);
  assert.equal("receipt" in payload, false);
  assert.equal("evidence" in payload, false);
}

for (const payload of [
  { operation: "find_destination", args: { query: "" } },
  { operation: "find_destination", args: { query: "mine", nodeRef: `nr1_${"A".repeat(22)}` } },
  { operation: "find_destination", args: { query: "mine", extra: true } },
]) {
  assert.equal(
    validateBridgeMessage(frame("navigation_read_request", payload), scope, now),
    "invalid_navigation_read_request",
  );
}
for (const payload of [
  { status: "resolved", reason: "exact_current_locale", destination: { kind: "label", label: "Mines" }, query: "mine" },
  {
    status: "candidates",
    reason: "fuzzy_match",
    candidates: [{ label: "Mines", score: 99, selector: { kind: "label", label: "Mines" } }],
  },
  { status: "candidates", reason: "fuzzy_match", candidates: [] },
]) {
  assert.equal(
    validateBridgeMessage(frame("navigation_read_result", payload), scope, now),
    "invalid_navigation_read_result",
  );
}

// The publication the Host matches against instead of asking the game a second time: one flat list per generation, and
// the refusals that keep it a bounded, complete answer.
const destinationRef = `dr1_${"A".repeat(21)}A`;
const indexRow = {
  label: "矿井",
  contextLabel: "山",
  fallbackLabel: "Mines",
  aliases: ["Mines"],
  relatedNpcs: [],
  serviceTerms: ["山洞萝卜"],
  ref: destinationRef,
};
assert.equal(validateBridgeMessage(frame("destination_index_request", {}), scope, now), null);
assert.equal(
  validateBridgeMessage(
    frame("destination_index_result", {
      status: "index",
      reason: "destination_index_published",
      generation: "a".repeat(64),
      destinations: [indexRow],
    }),
    scope,
    now,
  ),
  null,
);
assert.equal(
  validateBridgeMessage(
    frame("destination_index_result", {
      status: "blocked",
      reason: "destination_index_too_large",
      generation: null,
      destinations: null,
    }),
    scope,
    now,
  ),
  null,
);
for (const payload of [
  { status: "index", reason: "destination_index_published", generation: "a".repeat(64), destinations: [] },
  {
    status: "index",
    reason: "destination_index_published",
    generation: "a".repeat(64),
    destinations: [{ ...indexRow, ref: "dr1_short" }],
  },
  {
    status: "index",
    reason: "destination_index_published",
    generation: "a".repeat(64),
    destinations: [indexRow],
    score: 1,
  },
  { status: "blocked", reason: "destination_index_too_large", generation: "a".repeat(64), destinations: null },
  { status: "index", reason: "destination_index_published", generation: "a".repeat(64) },
]) {
  assert.equal(
    validateBridgeMessage(frame("destination_index_result", payload), scope, now),
    "invalid_destination_index_result",
  );
}
assert.equal(
  validateBridgeMessage(frame("destination_index_request", { generation: "a".repeat(64) }), scope, now),
  "invalid_destination_index_request",
);

console.log(
  JSON.stringify({
    state: "destination_search_replay_completed",
    validation: { valid: true, mutationCount: 0, executionReceiptCount: 0 },
  }),
);
