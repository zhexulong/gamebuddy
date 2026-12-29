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
 * is built and read where the replay reads them, and the refusal names what the world-map replay cannot state without
 * them: the frames it publishes and the validator that decides they are well formed.
 */
const BRIDGE_PROTOCOL = "../host/dist-test/extensions/stardew/bridge/protocol.js";
const STRICT_BRIDGE_JSON = "../host/dist-test/strict-bridge-json.js";
const HOST_ARTIFACT_ABSENT = "host_dist_test_artifact_absent: run pnpm --dir host build:test";
const WORLD_MAP_FACT =
  "the bridge envelope, its validator and the strict parse this world-map replay reads frames with";
const requireFromHere = createRequire(import.meta.url);
for (const artifact of [BRIDGE_PROTOCOL, STRICT_BRIDGE_JSON])
  if (!existsSync(new URL(artifact, import.meta.url)))
    throw new Error(`${HOST_ARTIFACT_ABSENT} (asked for ${WORLD_MAP_FACT})`);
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
const nodeRef = `nr1_${"A".repeat(22)}`;
const cursor = `wc1_${"B".repeat(22)}`;
const ref = `dr1_${"C".repeat(22)}`;

function frame(type, payload, correlationId = `corr_${randomUUID().replaceAll("-", "")}`) {
  return newEnvelope(type, scope, payload, correlationId, now);
}

const validRequest = frame("navigation_read_request", {
  operation: "inspect_world_map",
  args: { nodeRef },
});
const validResult = frame(
  "navigation_read_result",
  {
    status: "succeeded",
    reason: "world_map_observed",
    entries: [{ label: "Mines", nodeRef, destination: { kind: "ref", ref } }],
    nextCursor: cursor,
  },
  validRequest.correlationId,
);

for (const value of [validRequest, validResult]) {
  const parsed = parseStrictBridgeJson(JSON.stringify(value));
  assert.equal(validateBridgeMessage(parsed, scope, now), null);
}
assert.equal("executionId" in validResult.payload, false);
assert.equal("evidence" in validResult.payload, false);
assert.equal("receipt" in validResult.payload, false);

for (const payload of [
  { operation: "inspect_world_map", args: { nodeRef, cursor } },
  { operation: "inspect_world_map", args: { pageSize: 20 } },
  { operation: "find_destination", args: { query: "" } },
  { operation: "find_destination", args: { query: "mine", nodeRef } },
]) {
  assert.equal(
    validateBridgeMessage(frame("navigation_read_request", payload), scope, now),
    "invalid_navigation_read_request",
  );
}
for (const payload of [
  {
    status: "succeeded",
    reason: "world_map_observed",
    entries: [{ label: "Mines", nodeRef: `dr1_${"A".repeat(22)}` }],
  },
  { status: "succeeded", reason: "world_map_observed", entries: [], receipt: {} },
]) {
  assert.equal(
    validateBridgeMessage(frame("navigation_read_result", payload), scope, now),
    "invalid_navigation_read_result",
  );
}

console.log(
  JSON.stringify({
    state: "world_map_replay_completed",
    validation: { valid: true, mutationCount: 0, executionReceiptCount: 0 },
  }),
);
