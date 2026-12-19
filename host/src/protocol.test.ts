import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { isMachineTargetFact } from "./games/stardew/bridge/protocol-target-facts.js";

import {
  MAX_BODY_PROGRAM_NODES,
  diagnoseBridgeMessage,
  EXECUTION_REQUEST_ARGUMENT_CEILING,
  EXECUTION_REQUEST_ARGUMENT_RULES,
  MAX_MESSAGE_BYTES,
  newEnvelope,
  OBSERVE_ASKERS,
  type Scope,
  type Snapshot,
  serializeBounded,
  validateBridgeMessage,
  validateEnvelope,
  validateExecutionRequest,
} from "./games/stardew/bridge/protocol.js";

const scope: Scope = {
  integrationId: "stardew",
  saveId: "save_01",
  worldId: "world_01",
  playerId: "player_01",
  companionId: "companion_01",
};
/** One row of the merged `petTargets` family: a household pet, with what each site is about overridden. */
const petRow = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  targetId: "pet_deadbeef",
  x: 10,
  y: 12,
  kind: "pet",
  type: "Dog",
  friendship: 1,
  pettedToday: false,
  stationary: true,
  ...overrides,
});

const snapshot: Snapshot = {
  revision: 4,
  location: "Farm",
  tile: { x: 10, y: 11 },
  discoveryRadius: 6,
  stamina: 270,
  exhausted: false,
  health: 100,
  actionable: true,
  capabilities: ["move_to_tile"],
  catalogRevision: 1,
  enabledActionIds: ["move_to_tile"],
  presentationLocale: "en-US",
  timeOfDay: 600,
  dayOfMonth: 1,
  seasonIndex: 0,
  year: 1,
  weather: "sunny",
  activeExecution: null,
};
const now = 1_700_000_000_000;

const admissionChallenge = {
  programId: "program_1",
  nodeId: "node_1",
  nodeAttempt: 1,
  admissionAttempt: 2,
  stopEpoch: 3,
  catalogRevision: 4,
  policyIdentity: { value: "mod:policy/v1", capabilityRevision: 5 },
  actionId: "navigate_to_destination",
  canonicalBoundArgs: {
    destination: { type: "destination_selector", destination: { kind: "label", label: "Town" } },
    count: { type: "integer", canonicalValue: "9223372036854775807" },
    enabled: { type: "boolean", canonicalValue: "true" },
    text: { type: "string", canonicalValue: "" },
  },
  derivedResourceClaims: { actor: "player_1" },
  deadlineMs: 5000,
};
const admissionBinding = {
  programId: "program_1",
  nodeId: "node_1",
  nodeAttempt: 1,
  requestId: "request_1",
  idempotencyKey: "key_1",
  executionId: "execution_1",
};
const admissionGrant = {
  ...admissionChallenge,
  grantId: "grant_1",
  attachmentGeneration: "attachment:epoch/7",
  policyRevision: "host:policy/9",
  executionBinding: null,
};
function checkAdmission(payload: unknown, grant = false): string | null {
  return validateBridgeMessage(
    newEnvelope(grant ? "body_node_admission_grant" : "body_node_admission_challenge", scope, payload, "corr_1", now),
    scope,
    now,
  );
}

test("body admission challenge and grants preserve strings, destination and nullable full binding", () => {
  for (const payload of [
    admissionChallenge,
    {
      ...admissionChallenge,
      canonicalBoundArgs: {
        destination: { type: "destination_selector", destination: { kind: "ref", ref: "dr1_AAAAAAAAAAAAAAAAAAAAAA" } },
      },
    },
  ])
    assert.equal(checkAdmission(payload), null);
  for (const executionBinding of [null, admissionBinding]) {
    const envelope = newEnvelope(
      "body_node_admission_grant",
      scope,
      { ...admissionGrant, executionBinding },
      "corr_1",
      now,
    );
    const parsed = JSON.parse(serializeBounded(envelope));
    assert.equal(validateBridgeMessage(parsed, scope, now), null);
    assert.equal(parsed.payload.attachmentGeneration, "attachment:epoch/7");
    assert.equal(parsed.payload.policyRevision, "host:policy/9");
    assert.deepEqual(parsed.payload.executionBinding, executionBinding);
    assert.deepEqual(parsed.payload.canonicalBoundArgs.destination.destination, { kind: "label", label: "Town" });
  }
});

test("body admission rejects noncanonical scalar lexical forms and invalid selectors", () => {
  for (const canonicalValue of ["01", "-0", "+1", " 1", "1.0", "1e0", "9223372036854775808", "-9223372036854775809"]) {
    assert.notEqual(
      checkAdmission({ ...admissionChallenge, canonicalBoundArgs: { count: { type: "integer", canonicalValue } } }),
      null,
      canonicalValue,
    );
  }
  for (const canonicalValue of ["True", "0", "", 1, null])
    assert.notEqual(
      checkAdmission({ ...admissionChallenge, canonicalBoundArgs: { flag: { type: "boolean", canonicalValue } } }),
      null,
    );
  for (const destination of [
    { kind: "label", label: "" },
    { kind: "label", label: " " },
    { kind: "label", label: "e\u0301" },
    { kind: "label", label: "x".repeat(129) },
    { kind: "ref", ref: "opaque" },
    { kind: "ref", ref: "dr1_AAAAAAAAAAAAAAAAAAAAAB" },
    { kind: "label", label: "Town", extra: 0 },
  ]) {
    assert.notEqual(
      checkAdmission({
        ...admissionChallenge,
        canonicalBoundArgs: { target: { type: "destination_selector", destination } },
      }),
      null,
    );
  }
  assert.notEqual(
    checkAdmission({
      ...admissionChallenge,
      canonicalBoundArgs: { target: { type: "destination_selector", selector: { kind: "label", label: "Town" } } },
    }),
    null,
  );
});

const toolClaimChallenge = {
  ...admissionChallenge,
  derivedResourceClaims: { embodied_actor: "player_1", "tool:scythe": "tool:scythe" },
};

test("body admission admits a namespaced resource-claim key with its verbatim value", () => {
  // The Mod publishes a tool-family claim as `tool:<category>` on BOTH sides of the map (`key` and its value),
  // so admitting the key alone would still fail on the value predicate. This is the exact tuple the Mod sends.
  assert.equal(checkAdmission(toolClaimChallenge), null);
  assert.equal(checkAdmission({ ...admissionGrant, ...toolClaimChallenge }, true), null);
});

test("body admission refuses a resource-claim key outside the namespaced shape, one case per rule", () => {
  for (const claimKey of [
    "tool::scythe", // empty segment in the middle
    "tool:", // trailing colon leaves an empty last segment
    "tool:Scythe", // uppercase segment
    "a".repeat(129), // over the 128-character bound
  ])
    assert.notEqual(
      checkAdmission({ ...admissionChallenge, derivedResourceClaims: { [claimKey]: "player_1" } }),
      null,
      claimKey,
    );
  // A malformed VALUE is refused by the same rule, not just a malformed key: `tool:` is neither an opaque id
  // nor a valid claim key (its trailing colon leaves an empty segment).
  assert.notEqual(checkAdmission({ ...admissionChallenge, derivedResourceClaims: { "tool:scythe": "tool:" } }), null);
});

test("body admission still refuses a colon-bearing canonical-args name", () => {
  // `canonicalBoundArgs` keeps the bare rule: the Mod parses those names with IsOpaqueId/IsIdentifier and can
  // never send a colon there. This is what proves the shared key rule was not simply loosened.
  assert.notEqual(
    checkAdmission({
      ...admissionChallenge,
      canonicalBoundArgs: { "tool:scythe": { type: "string", canonicalValue: "" } },
    }),
    null,
  );
});

test("body admission enforces exact payload keys, policy identity, bounded maps and safe numbers", () => {
  for (const key of Object.keys(admissionChallenge)) {
    const payload: Record<string, unknown> = { ...admissionChallenge };
    delete payload[key];
    assert.notEqual(checkAdmission(payload), null, key);
    payload[key] = null;
    assert.notEqual(checkAdmission(payload), null, key);
  }
  for (const patch of [
    { extra: 0 },
    { nodeAttempt: 0 },
    { nodeAttempt: 2_147_483_648 },
    { admissionAttempt: 1.5 },
    { stopEpoch: -1 },
    { catalogRevision: Number.MAX_SAFE_INTEGER + 1 },
    { deadlineMs: 0 },
    { policyIdentity: { value: "", capabilityRevision: 5 } },
    { policyIdentity: { value: "policy", capabilityRevision: -1 } },
    { policyIdentity: { value: "policy", capabilityRevision: Number.MAX_SAFE_INTEGER + 1 } },
    { policyIdentity: { value: "policy", capabilityRevision: 5, extra: 0 } },
    { canonicalBoundArgs: { "bad key": { type: "string", canonicalValue: "" } } },
    {
      canonicalBoundArgs: Object.fromEntries(
        Array.from({ length: 33 }, (_, i) => [`arg_${i}`, { type: "string", canonicalValue: "" }]),
      ),
    },
    { derivedResourceClaims: Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`claim_${i}`, "actor"])) },
  ])
    assert.notEqual(checkAdmission({ ...admissionChallenge, ...patch }), null);
});

test("body admission grant rejects numeric opaque fields and malformed or missing binding", () => {
  for (const key of ["attachmentGeneration", "policyRevision", "grantId", "executionBinding"]) {
    const payload: Record<string, unknown> = { ...admissionGrant };
    delete payload[key];
    assert.notEqual(checkAdmission(payload, true), null);
    for (const value of [0, "", {}, undefined])
      assert.notEqual(checkAdmission({ ...admissionGrant, [key]: value }, true), null);
  }
  for (const key of Object.keys(admissionBinding)) {
    const binding: Record<string, unknown> = { ...admissionBinding };
    delete binding[key];
    assert.notEqual(checkAdmission({ ...admissionGrant, executionBinding: binding }, true), null);
  }
  for (const patch of [
    { extra: 0 },
    { programId: "other" },
    { nodeId: "other" },
    { nodeAttempt: 2 },
    { requestId: "bad id" },
  ])
    assert.notEqual(
      checkAdmission({ ...admissionGrant, executionBinding: { ...admissionBinding, ...patch } }, true),
      null,
    );
});

test("body admission preserves envelope scope, type and serialized frame limits", () => {
  const envelope = newEnvelope("body_node_admission_challenge", scope, admissionChallenge, "corr_1", now);
  assert.throws(
    () => serializeBounded({ ...envelope, payload: { ...admissionChallenge, extra: 0 } }),
    /invalid_body_node_admission/,
  );
  assert.throws(() => serializeBounded({ ...envelope, protocolVersion: 2 }), /unsupported_protocol_version/);
  assert.notEqual(validateBridgeMessage({ ...envelope, type: "body_node_admission_grant" }, scope, now), null);
  assert.notEqual(validateBridgeMessage({ ...envelope, scope: { ...scope, saveId: "other" } }, scope, now), null);
  assert.notEqual(validateBridgeMessage({ ...envelope, scope: { ...scope, extra: "field" } }, scope, now), null);
  // Sized RELATIVE to the accepted frame bound, because this test used to hardcode 32 KiB and stopped
  // testing anything once the bound was raised to 128 KiB - it then failed for the wrong reason (the payload
  // was fully valid), which is how a stale test masks itself. 64 arguments x 4 KiB is over any bound this
  // protocol has used, and stays over it if the bound moves again. The C# twin was fixed the same way.
  const oversizeChunk = 4 * 1024;
  const oversizeCount = 64;
  const oversized = {
    ...envelope,
    payload: {
      ...admissionChallenge,
      canonicalBoundArgs: Object.fromEntries(
        Array.from({ length: oversizeCount }, (_, i) => [
          `arg_${i}`,
          { type: "string", canonicalValue: "x".repeat(oversizeChunk) },
        ]),
      ),
    },
  };
  assert.throws(() => serializeBounded(oversized), /message_too_large/);
  assert.notEqual(validateBridgeMessage(oversized, scope, now), null);
});

test("current Mod hello acknowledgement wire projection is admitted", () => {
  const valid = newEnvelope(
    "hello_ack",
    scope,
    {
      sessionId: "session_01",
      capabilities: ["move_to_tile"],
      catalogRevision: 1,
      policyIdentity: { value: "0123456789abcdef0123456789abcdef", capabilityRevision: 1 },
      enabledActionIds: ["move_to_tile"],
      runtimeRole: "farmhand_client",
      launchGeneration: "generation_01",
      presentationLocale: "en-US",
      registrations: [
        {
          actionId: "move_to_tile",
          familyId: "movement_navigation",
          identityVersion: 1,
          lifecycle: "published",
          kind: "execution",
        },
      ],
    },
    "hello_01",
    now,
  );
  assert.equal(validateBridgeMessage(valid, scope, now), null);
  assert.equal(
    validateBridgeMessage({ ...valid, payload: { ...valid.payload, launchGeneration: null } }, scope, now),
    "invalid_hello_ack",
  );
  assert.equal(
    validateBridgeMessage(
      newEnvelope(
        "hello_ack",
        scope,
        {
          sessionId: "invalid session",
          capabilities: [],
          catalogRevision: 1,
          policyIdentity: { value: "0123456789abcdef0123456789abcdef", capabilityRevision: 1 },
          enabledActionIds: [],
          runtimeRole: "farmhand_client",
          launchGeneration: "generation_01",
          presentationLocale: "en-US",
          registrations: [
            {
              actionId: "move_to_tile",
              familyId: "movement_navigation",
              identityVersion: 1,
              lifecycle: "published",
              kind: "execution",
            },
          ],
        },
        "hello_02",
        now,
      ),
      scope,
      now,
    ),
    "invalid_hello_ack",
  );
  assert.equal(
    validateBridgeMessage(
      newEnvelope(
        "hello_ack",
        scope,
        {
          sessionId: "session_01",
          capabilities: [1],
          catalogRevision: 1,
          policyIdentity: { value: "0123456789abcdef0123456789abcdef", capabilityRevision: 1 },
          enabledActionIds: [],
          runtimeRole: "farmhand_client",
          launchGeneration: "generation_01",
          presentationLocale: "en-US",
          registrations: [
            {
              actionId: "move_to_tile",
              familyId: "movement_navigation",
              identityVersion: 1,
              lifecycle: "published",
              kind: "execution",
            },
          ],
        },
        "hello_03",
        now,
      ),
      scope,
      now,
    ),
    "invalid_hello_ack",
  );
});

test("an approach declaration admits exactly a relation and an optional distance", () => {
  // The declaration the Mod now publishes on hello_ack. Its two shapes are pinned here because the Host's
  // validator is what decides whether `plan_shape` ever sees the fact: a key it does not accept turns the whole
  // `hello_ack` into `invalid_hello_ack`, which is how the declaration went missing for every action.
  const declaring = (approach: unknown) =>
    newEnvelope(
      "hello_ack",
      scope,
      {
        sessionId: "session_01",
        capabilities: ["pickup_forage"],
        catalogRevision: 1,
        policyIdentity: { value: "0123456789abcdef0123456789abcdef", capabilityRevision: 1 },
        enabledActionIds: ["pickup_forage"],
        runtimeRole: "farmhand_client",
        launchGeneration: "generation_01",
        presentationLocale: "en-US",
        registrations: [
          {
            actionId: "pickup_forage",
            familyId: "resource_gathering",
            identityVersion: 1,
            lifecycle: "published",
            kind: "execution",
            descriptor: {
              arguments: [
                { name: "x", type: "integer" },
                { name: "y", type: "integer" },
              ],
              outputFacts: {},
              resourceTemplate: { claims: [] },
              effect: "write",
              postcondition: { name: "native_action_postcondition" },
              ...(approach === undefined ? {} : { approach }),
            },
          },
        ],
      },
      "hello_approach_01",
      now,
    );

  // Both legal shapes: the distance the Mod states, and the distance it does not (its serializer omits a null).
  assert.equal(validateBridgeMessage(declaring({ relation: "adjacent", withinTiles: 1 }), scope, now), null);
  assert.equal(validateBridgeMessage(declaring({ relation: "adjacent" }), scope, now), null);
  // `self_walked` is the Mod's second relation: the action closes the distance itself, so it states NO distance. The
  // Host passes the word through verbatim - it is the surface's own vocabulary - and only the shape is enforced here.
  assert.equal(validateBridgeMessage(declaring({ relation: "self_walked" }), scope, now), null);
  assert.equal(validateBridgeMessage(declaring(undefined), scope, now), null, "declaring nothing stays legal");

  for (const [reason, approach] of [
    ["an empty relation names nothing", { relation: "", withinTiles: 1 }],
    ["a non-string relation is not a word", { relation: 1 }],
    ["a third field would be a precondition nobody enforces", { relation: "adjacent", withinTiles: 1, note: "" }],
    ["a fractional distance is not a tile count", { relation: "adjacent", withinTiles: 1.5 }],
    ["a negative distance is not a tile count", { relation: "adjacent", withinTiles: -1 }],
    ["a string distance is not a tile count", { relation: "adjacent", withinTiles: "1" }],
    ["an explicit null is not the same as no distance stated", { relation: "adjacent", withinTiles: null }],
    ["the member must be an object", "adjacent"],
  ] as const)
    assert.equal(validateBridgeMessage(declaring(approach), scope, now), "invalid_hello_ack", reason);
});

test("catalog updates are exact and bounded", () => {
  const valid = newEnvelope(
    "catalog_update",
    scope,
    {
      catalogRevision: 2,
      policyIdentity: { value: "abcdef0123456789abcdef0123456789", capabilityRevision: 2 },
      enabledActionIds: ["move_to_tile"],
    },
    "catalog_01",
    now,
  );
  assert.equal(validateBridgeMessage(valid, scope, now), null);
  assert.equal(
    validateBridgeMessage({ ...valid, payload: { ...valid.payload, extra: true } }, scope, now),
    "invalid_catalog_update",
  );
});

test("hello acknowledgement and snapshot reject missing or invalid presentation locales", () => {
  const validHello = newEnvelope(
    "hello_ack",
    scope,
    {
      sessionId: "session_01",
      capabilities: ["move_to_tile"],
      catalogRevision: 1,
      policyIdentity: { value: "0123456789abcdef0123456789abcdef", capabilityRevision: 1 },
      enabledActionIds: ["move_to_tile"],
      runtimeRole: "farmhand_client",
      launchGeneration: "generation_01",
      presentationLocale: "en-US",
      registrations: [
        {
          actionId: "move_to_tile",
          familyId: "movement_navigation",
          identityVersion: 1,
          lifecycle: "published",
          kind: "execution",
        },
      ],
    },
    "hello_locale_01",
    now,
  );
  const { presentationLocale: _helloLocale, ...helloWithoutLocale } = validHello.payload;
  assert.equal(validateBridgeMessage({ ...validHello, payload: helloWithoutLocale }, scope, now), "invalid_hello_ack");
  assert.equal(
    validateBridgeMessage({ ...validHello, payload: { ...validHello.payload, presentationLocale: "" } }, scope, now),
    "invalid_hello_ack",
  );
  assert.equal(
    validateBridgeMessage({ ...validHello, payload: { ...validHello.payload, presentationLocale: 1 } }, scope, now),
    "invalid_hello_ack",
  );

  const validSnapshot = newEnvelope("snapshot", scope, snapshot, "snapshot_locale_01", now);
  const { presentationLocale: _snapshotLocale, ...snapshotWithoutLocale } = validSnapshot.payload;
  assert.equal(
    validateBridgeMessage({ ...validSnapshot, payload: snapshotWithoutLocale }, scope, now),
    "invalid_snapshot",
  );
  assert.equal(
    validateBridgeMessage(
      { ...validSnapshot, payload: { ...validSnapshot.payload, presentationLocale: "not a locale" } },
      scope,
      now,
    ),
    "invalid_snapshot",
  );
  assert.equal(
    validateBridgeMessage(
      { ...validSnapshot, payload: { ...validSnapshot.payload, presentationLocale: null } },
      scope,
      now,
    ),
    "invalid_snapshot",
  );
  assert.equal(
    diagnoseBridgeMessage({ ...validSnapshot, payload: snapshotWithoutLocale }, scope, now),
    "invalid_snapshot:presentationLocale",
  );
});

test("execution envelope accepts published bait_crab_pot", () => {
  const request = newEnvelope(
    "execution_request",
    scope,
    {
      requestId: "request_bait_01",
      idempotencyKey: "idempotency_bait_01",
      action: "bait_crab_pot",
      args: { slot: 1, x: 4, y: 8, expectedQualifiedItemId: "(O)685", expectedTargetId: "bait_target_01" },
      expectedRevision: 4,
      deadlineMs: now + 10_000,
    },
    "execution_bait_01",
    now,
  );
  assert.equal(validateBridgeMessage(request, scope, now), null);
});

/**
 * One `execution_request` payload per action, well formed at the wire layer: the argument NAMES are the declaration's
 * per-action business, so the frame carries an empty record and every action is judged as a frame rather than as a call.
 */
function executionRequestOf(action: string): Record<string, unknown> {
  return {
    requestId: "request_envelope_01",
    idempotencyKey: "idempotency_envelope_01",
    action,
    args: {},
    expectedRevision: snapshot.revision,
    deadlineMs: now + 10_000,
  };
}

function executionEnvelopeOf(payload: Record<string, unknown>) {
  return { ...newEnvelope("execution_request", scope, payload, "execution_envelope_01", now), payload };
}

/**
 * The six requirement sets an execution request answers to, one broken fact each and the code its declaration row gives.
 *
 * Measured on the expression this replaced, the six were partitioned across three disjuncts - `clear_fish_pond` had the
 * key set and the two ids, 27 actions were admitted by their name alone, and 74 had `args`, `expectedRevision` and
 * `deadlineMs` but no identity - so no action answered to all six, and not one of the 102 answered any of these six codes:
 * a frame was either admitted or refused with the one generic `invalid_execution_request`.
 */
const ENVELOPE_FACTS: readonly Readonly<{
  field: string;
  refusal: string;
  broken: (payload: Record<string, unknown>) => Record<string, unknown>;
}>[] = [
  {
    field: "the six-key envelope",
    refusal: "invalid_request",
    broken: ({ requestId: _requestId, ...withoutRequestId }) => withoutRequestId,
  },
  {
    field: "requestId, idempotencyKey",
    refusal: "invalid_request_id",
    broken: (payload) => ({ ...payload, requestId: "not an opaque id" }),
  },
  {
    field: "action",
    refusal: "unknown_action",
    broken: (payload) => ({ ...payload, action: "sell_item" }),
  },
  {
    field: "args",
    refusal: "invalid_args",
    broken: (payload) => ({ ...payload, args: 5 }),
  },
  {
    field: "the argument ceiling",
    refusal: "invalid_args",
    broken: (payload) => ({
      ...payload,
      args: Object.fromEntries(
        Array.from({ length: EXECUTION_REQUEST_ARGUMENT_CEILING + 1 }, (_, index) => [`argument${index}`, index]),
      ),
    }),
  },
  {
    field: "expectedRevision",
    refusal: "stale_snapshot",
    broken: (payload) => ({ ...payload, expectedRevision: "4" }),
  },
  {
    field: "deadlineMs",
    refusal: "invalid_deadline",
    broken: (payload) => ({ ...payload, deadlineMs: "soon" }),
  },
];

test("every action's envelope answers to the same requirements, whichever action it names", () => {
  // The population is the request declaration's own key set: an action added to the wire vocabulary and not to this test
  // is exactly the action a hand-written list here would have hidden.
  const actions = Object.keys(EXECUTION_REQUEST_ARGUMENT_RULES);
  const refused = actions.filter(
    (action) => validateBridgeMessage(executionEnvelopeOf(executionRequestOf(action)), scope, now) !== null,
  );
  assert.deepEqual(refused, [], `these actions' well-formed requests must be admitted: ${refused.join(", ")}`);

  for (const fact of ENVELOPE_FACTS) {
    const wrong = actions.filter(
      (action) =>
        validateBridgeMessage(executionEnvelopeOf(fact.broken(executionRequestOf(action))), scope, now) !==
        fact.refusal,
    );
    assert.deepEqual(
      wrong,
      [],
      `${fact.field}: these actions did not answer \`${fact.refusal}\` when that field was broken - ${wrong.join(", ")}`,
    );
  }
});

test("the wire envelope refuses a broken frame with the code the declaration gives that field", () => {
  for (const fact of ENVELOPE_FACTS) {
    const payload = fact.broken(executionRequestOf("move_to_tile"));
    assert.equal(
      validateBridgeMessage(executionEnvelopeOf(payload), scope, now),
      fact.refusal,
      `${fact.field}: the transport boundary must refuse the frame for the reason the declaration names`,
    );
    // The same frame through the send path: one requirement set, so one code. Reading it from `validateExecutionRequest`
    // rather than trusting the literal here is what keeps these two from drifting apart in silence.
    assert.equal(
      validateExecutionRequest(payload, snapshot, now),
      fact.refusal,
      `${fact.field}: the declaration must refuse this frame with the same code the wire envelope returned`,
    );
  }
  assert.equal(
    validateBridgeMessage(
      executionEnvelopeOf({ ...executionRequestOf("move_to_tile"), action: "sell_item" }),
      scope,
      now,
    ),
    "unknown_action",
    "the wire vocabulary is the request declaration's key set, read once; this frame reported invalid_execution_request " +
      "before, because the vocabulary was a list of id literals in the arm itself, and unknown_action is the more correct " +
      "of the two because every member of the frame is well formed and the action is the single fact that is wrong",
  );
});

test("protocol envelope rejects mismatched identity, version, stale timestamps, and unknown types", () => {
  const valid = newEnvelope("observe_request", scope, {}, "correlation_01", now);
  assert.equal(validateEnvelope(valid, scope, now), null);
  assert.equal(validateEnvelope({ ...valid, protocolVersion: 2 }, scope, now), "unsupported_protocol_version");
  assert.equal(
    validateEnvelope({ ...valid, scope: { ...scope, saveId: "other_save" } }, scope, now),
    "scope_mismatch:saveId",
  );
  assert.equal(validateEnvelope({ ...valid, timestampMs: now - 300_001 }, scope, now), "stale_or_invalid_timestamp");
  assert.equal(validateEnvelope({ ...valid, type: "teleport" }, scope, now), "unknown_message_type");
  assert.equal(validateBridgeMessage(valid, scope, now), null);
  assert.equal(validateBridgeMessage({ ...valid, payload: { extra: true } }, scope, now), "invalid_observe_request");
});

test("an observe request carries at most the one optional look, and every existing sender still sends nothing", () => {
  // THE DEFAULT IS THE FULL CENSUS. `light` is the one member the request grew, and it exists so the Host's ambient pump
  // can ask "did her situation move" without paying for ~78 `Discover*` radar walks (`OBSERVATION_LOOK`); the model's own
  // `stardew_observe` and the stale-snapshot re-take send `{}` and must keep asking exactly what they asked before.
  const full = newEnvelope("observe_request", scope, {}, "correlation_full", now);
  const light = newEnvelope("observe_request", scope, { light: true }, "correlation_light", now);
  assert.equal(validateBridgeMessage(full, scope, now), null, "the census is the shape every existing caller sends");
  assert.equal(validateBridgeMessage(light, scope, now), null, "and a body sync is the same frame with one member set");
  assert.equal(
    validateBridgeMessage({ ...light, payload: { light: "yes" } }, scope, now),
    "invalid_observe_request",
    "the member is a boolean, and a string here is a sender disagreeing with the Mod rather than a look",
  );
  assert.equal(
    validateBridgeMessage({ ...light, payload: { light: true, census: true } }, scope, now),
    "invalid_observe_request",
    "the allowance is enumerated: an unknown member is still refused, exactly as it was when the payload was empty",
  );
});

test("an observe request carries the asker the sender is billed under, and only a word the vocabulary declares", () => {
  // THE SENDER ALREADY PUTS IT ON THE WIRE: `StardewBridgeConnection.observe` sends `{ light: true, asker }`, and
  // `OBSERVE_ASKERS` is the one list of words both ends read. The validator's optional-key allowance still said `["light"]`,
  // so the frame every ambient refresh really sends was refused by shape - a legal ask reported as a malformed one.
  const aged = newEnvelope("observe_request", scope, { light: true, asker: "pump_aged" }, "correlation_aged", now);
  assert.equal(validateBridgeMessage(aged, scope, now), null, "a body sync names who is paying for it");
  for (const asker of OBSERVE_ASKERS) {
    assert.equal(
      validateBridgeMessage(
        newEnvelope("observe_request", scope, { light: true, asker }, `correlation_${asker}`, now),
        scope,
        now,
      ),
      null,
      `${asker} is one of the six words the vocabulary declares, so the wire accepts it`,
    );
  }
  assert.equal(
    validateBridgeMessage(
      newEnvelope("observe_request", scope, { asker: "model" }, "correlation_census", now),
      scope,
      now,
    ),
    null,
    "the census carries its asker too: the model's own read says `full` and names the payer it is billed to",
  );
  // ONE AUTHORITY, NOT A SECOND LIST: a word this build does not declare is refused by the same code as any other fault.
  assert.equal(
    validateBridgeMessage(
      newEnvelope("observe_request", scope, { light: true, asker: "probe_sampler" }, "correlation_undeclared", now),
      scope,
      now,
    ),
    "invalid_observe_request",
    "an asker outside `OBSERVE_ASKERS` is a sender disagreeing with the Host, not a seventh payer",
  );
  assert.equal(
    validateBridgeMessage(
      newEnvelope("observe_request", scope, { light: true, asker: 7 }, "correlation_numeric", now),
      scope,
      now,
    ),
    "invalid_observe_request",
    "and the member is a word, not a number",
  );
});

test("player-control receipts accept only the fixed acknowledged payload", () => {
  const receipt = newEnvelope(
    "player_control_receipt",
    scope,
    { controlId: "control_01", sourceEventId: "source_01", status: "accepted" },
    "control_01",
    now,
  );
  assert.equal(validateBridgeMessage(receipt, scope, now), null);
  assert.equal(
    validateBridgeMessage({ ...receipt, payload: { ...receipt.payload, status: "rejected" } }, scope, now),
    "invalid_player_control_receipt",
  );
  assert.equal(
    validateBridgeMessage({ ...receipt, payload: { controlId: "control_01", sourceEventId: "source_01" } }, scope, now),
    "invalid_player_control_receipt",
  );
});

test("bridge message payloads fail closed", () => {
  const hello = newEnvelope("hello", scope, { token: "a".repeat(16) }, "hello_01", now);
  assert.equal(validateBridgeMessage(hello, scope, now), null);
  assert.equal(validateBridgeMessage({ ...hello, payload: { token: "short" } }, scope, now), "invalid_hello_token");
  const snapshotWithPresentationLocale = newEnvelope(
    "snapshot",
    scope,
    { ...snapshot, presentationLocale: "en-US" },
    "snapshot_locale_01",
    now,
  );
  assert.equal(validateBridgeMessage(snapshotWithPresentationLocale, scope, now), null);
  const receipt = newEnvelope(
    "execution_receipt",
    scope,
    {
      executionId: "execution_01",
      requestId: "request_01",
      actionId: "move_to_tile",
      state: "succeeded",
      reasonCode: "target_reached",
      revision: 5,
      evidence: { tile: "11,12" },
      origin: { kind: "programme", programId: "plan_01", nodeId: "n001" },
    },
    "receipt_01",
    now,
  );
  assert.equal(validateBridgeMessage(receipt, scope, now), null);
  assert.equal(
    validateBridgeMessage({ ...receipt, payload: { ...receipt.payload, state: "made_up" } }, scope, now),
    "invalid_receipt",
  );
  // Optional piggybackedScene attachment on a succeeded Navigation receipt is
  // forwarded (never resolved/created by Host): valid scene passes, malformed
  // scene fails closed, unknown extra keys are rejected.
  const receiptWithScene = newEnvelope(
    "execution_receipt",
    scope,
    {
      executionId: "execution_01",
      requestId: "request_01",
      actionId: "navigate_to_destination",
      state: "succeeded",
      reasonCode: "navigation_completed",
      revision: 6,
      evidence: { detail: "destination=SeedShop;arrived=true" },
      origin: { kind: "programme", programId: "plan_01", nodeId: "n002" },
      piggybackedScene: {
        observationId: "so1_ABCDEFGHIJKLMNOPQRSTUV",
        currentLocation: "SeedShop",
        currentRegion: "SeedShop",
        affordances: [
          {
            ref: "sr1_abcdeF0123456789",
            kind: "chest",
            name: "Cash Register",
            distance: 1,
            direction: "East",
            actionHint: null,
          },
        ],
        summary: "1 actionable objects visible in SeedShop.",
        partial: false,
        truncatedReason: null,
        ground: null,
      },
    },
    "receipt_01b",
    now,
  );
  assert.equal(validateBridgeMessage(receiptWithScene, scope, now), null);
  assert.equal(
    validateBridgeMessage(
      {
        ...receiptWithScene,
        payload: {
          ...receiptWithScene.payload,
          piggybackedScene: { ...receiptWithScene.payload!.piggybackedScene, partial: "yes" },
        },
      },
      scope,
      now,
    ),
    "invalid_receipt",
  );
  assert.equal(
    validateBridgeMessage({ ...receiptWithScene, payload: { ...receiptWithScene.payload, extraKey: 1 } }, scope, now),
    "invalid_receipt",
  );
  const cancellationReceiptWithoutEvidence = newEnvelope(
    "execution_receipt",
    scope,
    {
      executionId: "execution_02",
      requestId: "request_02",
      actionId: "move_to_tile",
      state: "cancelled",
      reasonCode: "player_stop",
      revision: 6,
      evidence: null,
      origin: { kind: "standalone" },
    },
    "receipt_02",
    now,
  );
  assert.equal(validateBridgeMessage(cancellationReceiptWithoutEvidence, scope, now), null);
  const cancellationReceiptWithOmittedEvidence = newEnvelope(
    "execution_receipt",
    scope,
    {
      executionId: "execution_03",
      requestId: "request_03",
      actionId: "move_to_tile",
      state: "cancelled",
      reasonCode: "player_stop",
      revision: 7,
      origin: { kind: "standalone" },
    },
    "receipt_03",
    now,
  );
  assert.equal(validateBridgeMessage(cancellationReceiptWithOmittedEvidence, scope, now), "invalid_receipt");
  const validBodyTrace = newEnvelope(
    "semantic_event",
    scope,
    {
      kind: "execution_settled_succeeded",
      revision: 8,
      activeExecution: null,
      reasonCode: "body_trace",
      bodyTrace: {
        category: "execution_settled_succeeded",
        executionId: "execution_04",
        requestId: "request_04",
        tick: 12,
        revision: 8,
        location: "Farm",
        tile: { x: 10, y: 12 },
        // A body trace states the same provenance its receipt does (`validateBodyTrace` refuses a frame without it).
        origin: { kind: "programme", programId: "plan_trace_01", nodeId: "n01" },
      },
    },
    "semantic_trace_01",
    now,
  );
  assert.equal(validateBridgeMessage(validBodyTrace, scope, now), null);
  const validPlayerInput = newEnvelope(
    "semantic_event",
    scope,
    {
      kind: "player_input",
      revision: 8,
      activeExecution: null,
      reasonCode: "player_control",
      playerControl: {
        kind: "player_input",
        controlId: "control_01",
        sourceEventId: "source_01",
        text: "Go mine.",
        locale: "en-US",
        issuerPlayerId: "host_01",
      },
    },
    "semantic_player_input_01",
    now,
  );
  assert.equal(validateBridgeMessage(validPlayerInput, scope, now), null);
  assert.equal(
    validateBridgeMessage(
      {
        ...validPlayerInput,
        payload: {
          ...validPlayerInput.payload,
          playerControl: { ...validPlayerInput.payload.playerControl, issuerPlayerId: "" },
        },
      },
      scope,
      now,
    ),
    "invalid_semantic_event",
  );
  assert.equal(
    validateBridgeMessage(
      {
        ...validPlayerInput,
        payload: {
          ...validPlayerInput.payload,
          playerControl: { ...validPlayerInput.payload.playerControl, text: "/stop" },
        },
      },
      scope,
      now,
    ),
    null,
  );
  const validStop = newEnvelope(
    "semantic_event",
    scope,
    {
      kind: "stop_all",
      revision: 9,
      activeExecution: null,
      reasonCode: "player_control",
      playerControl: {
        kind: "stop_all",
        controlId: "control_02",
        sourceEventId: "source_02",
        locale: "en-US",
        issuerPlayerId: "host_01",
      },
    },
    "semantic_stop_01",
    now,
  );
  assert.equal(validateBridgeMessage(validStop, scope, now), null);
  const validBodySettled = newEnvelope(
    "semantic_event",
    scope,
    {
      kind: "body_settled",
      revision: 10,
      activeExecution: null,
      reasonCode: "stop_body_settled",
      stopObservation: {
        kind: "body_settled",
        stopId: "stop_01",
        sourceEventId: "source_03",
        epoch: 1,
      },
    },
    "semantic_body_settled_01",
    now,
  );
  assert.equal(validateBridgeMessage(validBodySettled, scope, now), null);
  assert.equal(
    validateBridgeMessage(
      { ...validBodySettled, payload: { ...validBodySettled.payload, stopObservation: undefined } },
      scope,
      now,
    ),
    "invalid_semantic_event",
  );
  assert.equal(
    validateBridgeMessage(
      {
        ...validBodySettled,
        payload: {
          ...validBodySettled.payload,
          stopObservation: { ...validBodySettled.payload.stopObservation, epoch: 0 },
        },
      },
      scope,
      now,
    ),
    "invalid_semantic_event",
  );
  assert.equal(
    validateBridgeMessage(
      {
        ...validStop,
        payload: { ...validStop.payload, playerControl: { ...validStop.payload.playerControl, text: "not_allowed" } },
      },
      scope,
      now,
    ),
    "invalid_semantic_event",
  );
  assert.equal(
    validateBridgeMessage(
      {
        ...validBodyTrace,
        payload: {
          ...validBodyTrace.payload,
          bodyTrace: { ...validBodyTrace.payload.bodyTrace, category: "body_idle" },
        },
      },
      scope,
      now,
    ),
    "invalid_semantic_event",
  );
  assert.equal(
    validateBridgeMessage(
      { ...validBodyTrace, payload: { ...validBodyTrace.payload, bodyTrace: undefined } },
      scope,
      now,
    ),
    "invalid_semantic_event",
  );
  const malformedSnapshot = newEnvelope(
    "snapshot",
    scope,
    {
      revision: 1,
      location: "Farm",
      discoveryRadius: 6,
      tile: { x: Number.NaN, y: 1 },
      stamina: 1,
      exhausted: false,
      health: 1,
      actionable: true,
      capabilities: [],
      presentationLocale: "en-US",
      timeOfDay: 600,
      dayOfMonth: 1,
      seasonIndex: 0,
      year: 1,
      activeExecution: null,
    },
    "snapshot_01",
    now,
  );
  assert.equal(validateBridgeMessage(malformedSnapshot, scope, now), "invalid_snapshot");
  const nativeSnapshotWithoutNullableActive = newEnvelope(
    "snapshot",
    scope,
    { ...snapshot, currentTool: "(T)Axe", inventorySlots: 12, activeExecution: undefined },
    "snapshot_native_01",
    now,
  );
  assert.equal(validateBridgeMessage(nativeSnapshotWithoutNullableActive, scope, now), null);
  const badActive = newEnvelope(
    "snapshot",
    scope,
    {
      ...snapshot,
      activeExecution: {
        executionId: "execution_01",
        requestId: "request_01",
        action: "move_to_tile",
        state: "made_up",
        reasonCode: "bad",
        evidence: null,
      },
    },
    "snapshot_02",
    now,
  );
  assert.equal(validateBridgeMessage(badActive, scope, now), "invalid_snapshot");
  // `exhausted` is an optional boolean; a non-boolean is rejected, a boolean is accepted.
  assert.equal(
    validateBridgeMessage(
      newEnvelope("snapshot", scope, { ...snapshot, exhausted: "tired" }, "snapshot_exhausted_01", now),
      scope,
      now,
    ),
    "invalid_snapshot",
  );
  assert.equal(
    validateBridgeMessage(
      newEnvelope("snapshot", scope, { ...snapshot, exhausted: true }, "snapshot_exhausted_02", now),
      scope,
      now,
    ),
    null,
  );
  assert.equal(
    validateBridgeMessage(
      newEnvelope("error", scope, { reasonCode: "authentication_failed" }, "error_01", now),
      scope,
      now,
    ),
    null,
  );
  const snapshotWithSoilTiles = newEnvelope(
    "snapshot",
    scope,
    {
      ...snapshot,
      doorTargets: [{ sourceX: 10, sourceY: 11, targetLocation: "FarmHouse", targetX: 9, targetY: 9 }],
      soilTiles: [
        { x: 10, y: 12, blockX: 10, blockY: 12, blockW: 2, blockH: 1 },
        { x: 11, y: 12, blockX: 10, blockY: 12, blockW: 2, blockH: 1 },
      ],
      itemTargets: [
        {
          targetId: "forage_deadbeef",
          x: 10,
          y: 12,
          kind: "forage",
          qualifiedItemId: "(O)399",
          displayName: "Spring Onion",
          stack: 1,
        },
        {
          targetId: "item_0_0_deadbeef",
          x: 10,
          y: 12,
          kind: "item",
          qualifiedItemId: "(O)388",
          displayName: "Wood",
          stack: 1,
        },
      ],
      cropTargets: [
        { targetId: "crop_deadbeef", x: 10, y: 12, cropId: "24", displayName: "Parsnip" },
        {
          targetId: "harvest_deadbeef",
          x: 10,
          y: 12,
          cropId: "24",
          qualifiedHarvestItemId: "(O)24",
          displayName: "Parsnip",
          regrowsAfterHarvest: false,
        },
      ],
      seedTargets: [
        { targetId: "seed_deadbeef", slot: 2, x: 10, y: 12, qualifiedItemId: "(O)472", displayName: "Parsnip Seeds" },
      ],
      fertilizerTargets: [
        {
          targetId: "fertilizer_deadbeef",
          slot: 3,
          x: 10,
          y: 12,
          qualifiedItemId: "(O)368",
          displayName: "Basic Fertilizer",
        },
      ],
      debrisTargets: [
        {
          targetId: "debris_deadbeef",
          slot: 4,
          x: 10,
          y: 12,
          parentSheetIndex: 600,
          toolKind: "axe",
          requiredUpgradeLevel: 1,
          health: 10,
        },
      ],
      npcRelationshipTargets: [
        {
          targetId: "npc_deadbeef",
          x: 10,
          y: 12,
          npcName: "Abigail",
          friendshipPoints: 500,
          friendshipStatus: "Friendly",
          talkedToToday: false,
          giftsToday: 0,
          giftsThisWeek: 0,
          marker: "none",
          isSleeping: false,
        },
      ],
      villagerWhereabouts: [
        {
          targetId: "npc_relationship_abigail",
          npcName: "Abigail",
          displayName: "Abigail",
          location: "Farm",
          x: 10,
          y: 12,
          inCurrentLocation: true,
        },
        {
          targetId: "npc_relationship_jodi",
          npcName: "Jodi",
          displayName: "Jodi",
          location: "SeedShop",
          x: 3,
          y: 8,
          inCurrentLocation: false,
        },
      ],
      petTargets: [petRow({ friendship: 500, stationary: false })],
      animalProductTargets: [
        {
          targetId: "animal_product_deadbeef",
          slot: 6,
          x: 10,
          y: 12,
          animalType: "Cow",
          qualifiedProduceItemId: "(O)184",
          displayName: "Milk",
          toolKind: "milk_pail",
          produceStack: 1,
        },
      ],
      feedTroughTargets: [{ targetId: "feed_trough_deadbeef", slot: 7, x: 10, y: 11, bagHay: 2 }],
      inventoryItemFacts: [{ slot: 8, qualifiedItemId: "(O)184", displayName: "Milk", stack: 1 }],
      foodTargets: [
        { slot: 5, qualifiedItemId: "(O)216", displayName: "Bread", stack: 3, edibility: 20, isDrink: false },
      ],
    },
    "snapshot_soil_01",
    now,
  );
  assert.equal(validateBridgeMessage(snapshotWithSoilTiles, scope, now), null);
  assert.equal(
    validateBridgeMessage(
      newEnvelope(
        "snapshot",
        scope,
        {
          ...snapshot,
          warps: Array.from({ length: 513 }, () => ({
            sourceX: 1,
            sourceY: 1,
            targetLocation: "Farm",
            targetX: 1,
            targetY: 1,
          })),
        },
        "snapshot_warps_01",
        now,
      ),
      scope,
      now,
    ),
    "invalid_snapshot",
  );
  assert.equal(
    validateBridgeMessage(
      newEnvelope("snapshot", scope, { ...snapshot, soilTiles: [{ x: -1, y: 12 }] }, "snapshot_soil_02", now),
      scope,
      now,
    ),
    "invalid_snapshot",
  );
  assert.equal(
    validateBridgeMessage(
      newEnvelope(
        "snapshot",
        scope,
        {
          ...snapshot,
          itemTargets: [
            {
              targetId: "forage_deadbeef",
              x: 10,
              y: 12,
              kind: "forage",
              qualifiedItemId: "",
              displayName: "Spring Onion",
              stack: 1,
            },
          ],
        },
        "snapshot_forage_01",
        now,
      ),
      scope,
      now,
    ),
    "invalid_snapshot",
  );
  assert.equal(
    validateBridgeMessage(
      newEnvelope(
        "snapshot",
        scope,
        {
          ...snapshot,
          seedTargets: [
            { targetId: "seed_deadbeef", slot: 2, x: 10, y: 12, qualifiedItemId: "", displayName: "Seeds" },
          ],
        },
        "snapshot_seed_01",
        now,
      ),
      scope,
      now,
    ),
    "invalid_snapshot",
  );
  assert.equal(
    validateBridgeMessage(
      newEnvelope(
        "snapshot",
        scope,
        {
          ...snapshot,
          debrisTargets: [
            {
              targetId: "debris_deadbeef",
              slot: 4,
              x: 10,
              y: 12,
              parentSheetIndex: 752,
              toolKind: "pickaxe",
              requiredUpgradeLevel: 0,
            },
          ],
        },
        "snapshot_debris_missing_health_01",
        now,
      ),
      scope,
      now,
    ),
    "invalid_snapshot",
  );
  assert.equal(
    validateBridgeMessage(
      newEnvelope(
        "snapshot",
        scope,
        {
          ...snapshot,
          debrisTargets: [
            {
              targetId: "debris_deadbeef",
              slot: 4,
              x: 10,
              y: 12,
              parentSheetIndex: 752,
              toolKind: "pickaxe",
              requiredUpgradeLevel: 0,
              health: 0,
            },
          ],
        },
        "snapshot_debris_invalid_health_01",
        now,
      ),
      scope,
      now,
    ),
    "invalid_snapshot",
  );
  assert.equal(
    validateBridgeMessage(
      newEnvelope(
        "snapshot",
        scope,
        { ...snapshot, inventoryItemFacts: [{ slot: 3, qualifiedItemId: "(O)184", displayName: "Milk", stack: 0 }] },
        "snapshot_inventory_01",
        now,
      ),
      scope,
      now,
    ),
    "invalid_snapshot",
  );
});

test("snapshot target facts reject schema-forbidden extra keys before Host consumers use them", () => {
  const crabPotPlacement = {
    targetId: "crab_pot_placement_0123456789abcdef",
    location: "Farm",
    slot: 4,
    x: 10,
    y: 12,
    qualifiedItemId: "(O)710",
  };
  const crabPot = {
    targetId: "crab_pot_0123456789abcdef",
    location: "Farm",
    x: 10,
    y: 12,
    qualifiedItemId: "(O)710",
    displayName: "Crab Pot",
    ownerId: "1",
    readyToCollect: true,
    outputQualifiedItemId: "(O)715",
    outputStack: 1,
    needsBait: false,
  };
  const families: readonly [string, Record<string, unknown>][] = [
    ["toolSlots", { slot: 4, label: "Axe" }],
    ["wateringCanFacts", { slot: 4, qualifiedItemId: "(T)WateringCan", label: "Watering Can", water: 40, max: 40 }],
    ["refillWateringCanTargets", { targetId: "refill_deadbeef", x: 10, y: 12 }],
    [
      "forageTargets",
      {
        targetId: "forage_deadbeef",
        x: 10,
        y: 12,
        qualifiedItemId: "(O)16",
        displayName: "Wild Horseradish",
        stack: 1,
      },
    ],
    [
      "itemTargets",
      { targetId: "item_deadbeef", x: 10, y: 12, qualifiedItemId: "(O)388", displayName: "Wood", stack: 1 },
    ],
    ["cropTargets", { targetId: "crop_deadbeef", x: 10, y: 12, cropId: "24", displayName: "Parsnip" }],
    [
      "cropTargets",
      {
        targetId: "harvest_deadbeef",
        x: 10,
        y: 12,
        cropId: "24",
        qualifiedHarvestItemId: "(O)24",
        displayName: "Parsnip",
        regrowsAfterHarvest: false,
      },
    ],
    [
      "woodFenceTargets",
      { targetId: "fence_deadbeef", location: "Farm", slot: 4, x: 10, y: 12, qualifiedItemId: "(O)322" },
    ],
    [
      "woodFenceResultTargets",
      {
        targetId: "fence_deadbeef",
        location: "Farm",
        slot: 4,
        x: 10,
        y: 12,
        qualifiedItemId: "(O)322",
        isFence: true,
        isGate: false,
        health: 10,
        maxHealth: 10,
      },
    ],
    ["crabPotPlacementTargets", crabPotPlacement],
    ["crabPotTargets", crabPot],
    [
      "crabPotResultTargets",
      { ...crabPotPlacement, ownerId: "1", offsetX: 0, offsetY: 0, overlayTiles: [], displayName: "Crab Pot" },
    ],
    [
      "baitCrabPotResultTargets",
      { ...crabPotPlacement, baitQualifiedItemId: "(O)685", ownerId: "1", baitStack: 1, displayName: "Crab Pot" },
    ],
    [
      "seedTargets",
      { targetId: "seed_deadbeef", slot: 2, x: 10, y: 12, qualifiedItemId: "(O)472", displayName: "Parsnip Seeds" },
    ],
    [
      "debrisTargets",
      {
        targetId: "debris_deadbeef",
        slot: 4,
        x: 10,
        y: 12,
        parentSheetIndex: 752,
        toolKind: "pickaxe",
        requiredUpgradeLevel: 0,
        health: 8,
      },
    ],
    [
      "rockSourceTargets",
      { targetId: "rock_deadbeef", location: "Farm", x: 10, y: 12, qualifiedItemId: "(O)2", health: 1 },
    ],
    ["hoeDirtTargets", { targetId: "dirt_deadbeef", location: "Farm", x: 10, y: 12, watered: false, crop: false }],
    [
      "artifactSpotTargets",
      { targetId: "artifact_deadbeef", location: "Farm", x: 10, y: 12, qualifiedItemId: "(O)590" },
    ],
    [
      "artifactSpotResultTargets",
      { targetId: "artifact_deadbeef", location: "Farm", x: 10, y: 12, crop: false, ground: true },
    ],
    [
      "machineTargets",
      {
        targetId: "machine_deadbeef",
        x: 10,
        y: 12,
        qualifiedItemId: "(BC)12",
        readyForHarvest: false,
        minutesUntilReady: 10,
      },
    ],
    [
      "treeChopSourceTargets",
      {
        targetId: "tree_deadbeef",
        location: "Farm",
        x: 10,
        y: 12,
        treeType: "",
        growthStage: 5,
        health: 1,
        stump: false,
        moss: false,
        tapped: false,
      },
    ],
    [
      "treeChopResultTargets",
      {
        targetId: "tree_deadbeef",
        location: "Farm",
        x: 10,
        y: 12,
        treeType: "Oak",
        health: 5,
        stump: true,
        moss: false,
        tapped: false,
      },
    ],
    [
      "npcRelationshipTargets",
      {
        targetId: "npc_deadbeef",
        x: 10,
        y: 12,
        npcName: "Abigail",
        friendshipPoints: 0,
        friendshipStatus: "Neutral",
        talkedToToday: false,
        giftsToday: 0,
        giftsThisWeek: 0,
      },
    ],
    ["petTargets", petRow()],
    [
      "animalProductTargets",
      {
        targetId: "animal_deadbeef",
        slot: 4,
        x: 10,
        y: 12,
        animalType: "Cow",
        qualifiedProduceItemId: "(O)184",
        toolKind: "milk_pail",
        produceStack: 1,
      },
    ],
    ["feedTroughTargets", { targetId: "trough_deadbeef", slot: 4, x: 10, y: 12, bagHay: 1 }],
    ["inventoryItemFacts", { slot: 4, qualifiedItemId: "(O)184", stack: 1 }],
    ["foodTargets", { slot: 4, qualifiedItemId: "(O)216", stack: 1, edibility: 20, isDrink: false }],
    [
      "craftingRecipeTargets",
      { targetId: "Wood_Fence", displayName: "Wood Fence", ingredientsAvailable: true, missingIngredients: [] },
    ],
    [
      "cookingRecipeTargets",
      {
        targetId: "Fried_Egg",
        displayName: "Fried Egg",
        ingredientsAvailable: false,
        missingIngredients: [{ qualifiedItemId: "(O)180", displayName: "Egg", needed: 1, held: 0 }],
      },
    ],
    [
      "cookingStationTargets",
      { targetId: "cooking_station_0123456789abcdef", location: "FarmHouse", x: 4, y: 5, stationKind: "kitchen" },
    ],
    [
      "minecartTargets",
      {
        targetId: "minecart_0123456789abcdef",
        networkId: "Default",
        destinationId: "BusStop",
        displayName: "Bus Stop",
        price: 0,
        stationX: 10,
        stationY: 10,
        targetLocation: "BusStop",
        targetTileX: 20,
        targetTileY: 12,
      },
    ],
  ];
  for (const [field, target] of families) {
    assert.equal(
      validateBridgeMessage(
        newEnvelope(
          "snapshot",
          scope,
          { ...snapshot, [field]: [{ ...target, unexpected: true }] },
          `snapshot_${field}_extra`,
          now,
        ),
        scope,
        now,
      ),
      "invalid_snapshot",
      field,
    );
  }
});

test("crab pot snapshot facts accept decimal-string owner ids and refuse the old numeric shape", () => {
  const base = {
    targetId: "crab_pot_0123456789abcdef",
    location: "Farm",
    x: 10,
    y: 12,
    qualifiedItemId: "(O)710",
    displayName: "Crab Pot",
  };
  const validPot = { ...base, ownerId: "680508790015262242", readyToCollect: false, needsBait: true };
  const validResult = {
    targetId: "crab_pot_placement_0123456789abcdef",
    location: "Farm",
    slot: 4,
    x: 10,
    y: 12,
    qualifiedItemId: "(O)710",
    displayName: "Crab Pot",
    ownerId: "680508790015262242",
    offsetX: 0,
    offsetY: 0,
    overlayTiles: [],
  };
  const validate = (payload: Record<string, unknown>) =>
    validateBridgeMessage(newEnvelope("snapshot", scope, payload, "snapshot_crab_owner", now), scope, now);
  assert.equal(validate({ ...snapshot, crabPotTargets: [validPot], crabPotResultTargets: [validResult] }), null);
  assert.equal(
    validate({ ...snapshot, crabPotTargets: [{ ...validPot, ownerId: Number.MAX_SAFE_INTEGER + 1 }] }),
    "invalid_snapshot",
  );
  assert.equal(validate({ ...snapshot, crabPotResultTargets: [{ ...validResult, ownerId: 1 }] }), "invalid_snapshot");
});

test("the native litter-category targets accept any bounded item id, not one pinned id", () => {
  // Both categories are native predicates, not one item id each:
  //   - breakable stone is `Category == -999 && Name == "Stone"` (Object.cs:6082),
  //     and Object.cs:920-943 gives 8/10/12/14/25 their own durability while every
  //     other stone id lands on the `default` arm at durability 1;
  //   - a diggable artifact spot is `(O)590` OR `(O)SeedSpot` (Object.cs:1310),
  //     and both ids spawn at every site (GameLocation.cs:15233, Mountain.cs:272).
  // Pinning one id in this layer rejected the Mod's own correct discovery, which
  // failed the whole snapshot and blocked every action on the Farm.
  const cases: ReadonlyArray<readonly [string, Record<string, unknown>, Record<string, unknown>]> = [
    [
      "rockSourceTargets",
      {
        targetId: "rock_deadbeef",
        location: "Farm",
        x: 10,
        y: 12,
        qualifiedItemId: "(O)343",
        displayName: "Stone",
        health: 1,
      },
      {
        targetId: "rock_deadbeef",
        location: "Farm",
        x: 10,
        y: 12,
        qualifiedItemId: "(O)2",
        displayName: "Stone",
        health: 1,
      },
    ],
    [
      "artifactSpotTargets",
      {
        targetId: "artifact_deadbeef",
        location: "Farm",
        x: 10,
        y: 12,
        qualifiedItemId: "(O)SeedSpot",
        displayName: "Artifact Spot",
      },
      {
        targetId: "artifact_deadbeef",
        location: "Farm",
        x: 10,
        y: 12,
        qualifiedItemId: "(O)590",
        displayName: "Artifact Spot",
      },
    ],
  ];
  for (const [field, nativeVariant, pinnedVariant] of cases) {
    for (const accepted of [nativeVariant, pinnedVariant]) {
      assert.equal(
        validateBridgeMessage(
          newEnvelope("snapshot", scope, { ...snapshot, [field]: [accepted] }, `snapshot_${field}_variant`, now),
          scope,
          now,
        ),
        null,
        `${field} must accept ${JSON.stringify(accepted.qualifiedItemId)}`,
      );
    }
    // The id stays typed and bounded: an empty or oversized token is still invalid.
    for (const rejected of ["", "x".repeat(129), 2, null]) {
      assert.equal(
        validateBridgeMessage(
          newEnvelope(
            "snapshot",
            scope,
            { ...snapshot, [field]: [{ ...nativeVariant, qualifiedItemId: rejected }] },
            `snapshot_${field}_bad`,
            now,
          ),
          scope,
          now,
        ),
        "invalid_snapshot",
        `${field} must reject ${JSON.stringify(rejected)}`,
      );
    }
  }
});

test("rockSourceTargets carries real durability, and refuses only a value outside the schema's bound", () => {
  // `health` is the rock's remaining durability. It used to be `const 1`, i.e. "the basic pickaxe removes it in one
  // swing", which refused every multi-hit rock the Mod had correctly discovered - and because the schema refuses the
  // WHOLE snapshot, one mine node on screen blocked every action. `Pickaxe.DoFunction` subtracts
  // `Math.Max(1, upgradeLevel + 1) + additionalPower` per swing (Pickaxe.cs:139-140), so a rock's durability is a
  // population (1-25: Farm.cs:540-606, MineShaft.cs:1733-1798, :4351-4460), not one value.
  const rock = {
    targetId: "rock_deadbeef",
    location: "Farm",
    x: 10,
    y: 12,
    qualifiedItemId: "(O)751",
    displayName: "Copper Node",
  };
  for (const health of [1, 2, 3, 4, 6, 8, 12, 16, 25]) {
    assert.equal(
      validateBridgeMessage(
        newEnvelope(
          "snapshot",
          scope,
          { ...snapshot, rockSourceTargets: [{ ...rock, health }] },
          `snapshot_rock_${health}`,
          now,
        ),
        scope,
        now,
      ),
      null,
      `a durability-${health} rock is a real rock`,
    );
  }
  for (const health of [0, -1, 101, 1.5, "1", null]) {
    assert.equal(
      validateBridgeMessage(
        newEnvelope(
          "snapshot",
          scope,
          { ...snapshot, rockSourceTargets: [{ ...rock, health }] },
          "snapshot_rock_bad",
          now,
        ),
        scope,
        now,
      ),
      "invalid_snapshot",
      `health=${JSON.stringify(health)} is not a durability`,
    );
  }
});

test("clear_cask requires exact target coordinates and the selected tool slot", () => {
  const request = {
    requestId: "request_clear_cask_01",
    idempotencyKey: "idempotency_clear_cask_01",
    action: "clear_cask",
    args: { slot: 2, x: 11, y: 12, expectedTargetId: "cask_0123456789abcdef" },
    expectedRevision: snapshot.revision,
    deadlineMs: now + 10_000,
  };
  const enabled = { ...snapshot, capabilities: [...snapshot.capabilities, "clear_cask"] };
  assert.equal(validateExecutionRequest(request, enabled, now), null);
  assert.equal(
    validateExecutionRequest(
      { ...request, args: { x: 11, y: 12, expectedTargetId: "cask_0123456789abcdef" } },
      enabled,
      now,
    ),
    "invalid_args",
  );
  assert.equal(
    validateExecutionRequest({ ...request, args: { ...request.args, slot: 99 } }, enabled, now),
    "invalid_cask_target",
  );
});

test("execution validation fails closed for stale, unknown, malformed, and unactionable requests", () => {
  const valid = {
    requestId: "request_01",
    idempotencyKey: "idempotency_01",
    action: "move_to_tile",
    args: { x: 11, y: 12 },
    expectedRevision: 4,
    deadlineMs: now + 10_000,
  };
  assert.equal(validateExecutionRequest(valid, snapshot, now), null);
  assert.equal(
    validateExecutionRequest({ ...valid, args: { ...valid.args, unexpected: true } }, snapshot, now),
    "invalid_args",
  );
  assert.equal(validateExecutionRequest({ ...valid, expectedRevision: 3 }, snapshot, now), "stale_snapshot");
  assert.equal(validateExecutionRequest({ ...valid, action: "sell_item" }, snapshot, now), "unknown_action");
  assert.equal(
    validateExecutionRequest(
      { ...valid, action: "sop_composite_pipeline", args: { pipelinePayload: {} } },
      { ...snapshot, capabilities: [...snapshot.capabilities, "sop_composite_pipeline"] },
      now,
    ),
    "unknown_action",
  );
  const navigateByLabel = {
    ...valid,
    action: "navigate_to_destination",
    args: { destination: { kind: "label", label: "Mine" } },
  };
  const navigationSnapshot = {
    ...snapshot,
    capabilities: [...snapshot.capabilities, "navigate_to_destination"],
  };
  const canonicalUrlSafeRef = "dr1_-_-_-_-_-_-_-_-_-_-_AQ";
  const nonCanonicalSixteenByteRef = "dr1_AAAAAAAAAAAAAAAAAAAAAB";
  assert.equal(validateExecutionRequest(navigateByLabel, navigationSnapshot, now), null);
  assert.equal(
    validateExecutionRequest(
      { ...navigateByLabel, args: { destination: { kind: "ref", ref: canonicalUrlSafeRef } } },
      navigationSnapshot,
      now,
    ),
    null,
  );
  // The arm a selector does not use may be written OUT as `null`: `find_destination` publishes its selector that way
  // (`{"kind":"label","label":"Mine","ref":null}`), so the object the model copies straight out of that answer has
  // to be sendable. The absent arm's spelling is not a fact (`readDestinationSelector`).
  for (const destination of [
    { kind: "label", label: "Mine", ref: null },
    { kind: "ref", label: null, ref: canonicalUrlSafeRef },
  ])
    assert.equal(
      validateExecutionRequest({ ...navigateByLabel, args: { destination } }, navigationSnapshot, now),
      null,
      JSON.stringify(destination),
    );
  for (const destination of [
    { kind: "label", label: "" },
    { kind: "label", label: " Mine" },
    { kind: "label", label: "Mine " },
    { kind: "ref", ref: "destinationRef" },
    { kind: "ref", ref: null },
    { kind: "ref", ref: "dr1_mine" },
    { kind: "ref", ref: "dr1_aaaaaaaaaaaaaaaaaaaaaaa" },
    { kind: "ref", ref: "dr1_AAAAAAAAAAAAAAAAAAAAA!" },
    { kind: "ref", ref: nonCanonicalSixteenByteRef },
    // Both arms present names two destinations at once, and an unknown key is not part of the closed shape.
    { kind: "label", label: "Mine", ref: canonicalUrlSafeRef },
    { kind: "label", label: "Mine", tile: "10,11" },
  ]) {
    assert.equal(
      validateExecutionRequest({ ...navigateByLabel, args: { destination } }, navigationSnapshot, now),
      "invalid_navigation_destination",
    );
  }
  assert.equal(
    validateExecutionRequest(
      {
        ...navigateByLabel,
        args: { destination: { kind: "label", label: "Mine" }, destinationRef: "dr1_AAAAAAAAAAAAAAAAAAAAAA" },
      },
      navigationSnapshot,
      now,
    ),
    "invalid_args",
  );

  // `travel` RETIRED into `enter_exit` (`312611c58`), so the wire has no such action and this file stops pinning one:
  // a request naming it is `unknown_action`, which the assertion below states once instead of describing a shape that
  // no longer exists.
  assert.equal(
    validateExecutionRequest({ ...valid, action: "travel", args: { x: 10, y: 10 } }, snapshot, now),
    "unknown_action",
  );
  const enterExit = { ...valid, action: "enter_exit", args: { x: 10, y: 11 } };
  assert.equal(
    validateExecutionRequest(enterExit, { ...snapshot, capabilities: [...snapshot.capabilities, "enter_exit"] }, now),
    null,
  );
  assert.equal(
    validateExecutionRequest(
      { ...enterExit, args: { x: -1, y: 11 } },
      { ...snapshot, capabilities: [...snapshot.capabilities, "enter_exit"] },
      now,
    ),
    null,
    "an edge exit's door/warp source is `-1`; the snapshot publishes it, so asking for it is legal",
  );
  // The floor is the warp SOURCE floor, not "any negative": one tile further out is still refused by name, and a
  // WALK target keeps the in-map floor - `move_to_tile(-1, ...)` is not a request the Mod can run.
  for (const [action, args, code] of [
    ["enter_exit", { x: -2, y: 11 }, "invalid_door_target"],
    ["move_to_tile", { x: -1, y: 10 }, "invalid_target_tile"],
  ] as const) {
    assert.equal(
      validateExecutionRequest(
        { ...valid, action, args },
        { ...snapshot, capabilities: [...snapshot.capabilities, action] },
        now,
      ),
      code,
      `${action} must still refuse an off-map tile it cannot use`,
    );
  }
  // `ride_minecart` is its own action: the station tile AND an opaque ride selector are both mandatory, so a missing
  // selector is malformed rather than an ordinary warp. WHICH ride the selector names is not decided here: the station's
  // own `MinecartTransport` action and the destinations it offers are live native state, and `ResolveMinecartRide`
  // answers `minecart_target_changed` for one this station no longer offers. A snapshot that never advertised the ride -
  // the stale case - must therefore reach the Mod instead of being refused by the Host with the game's own vocabulary.
  const minecartCapability = { ...snapshot, capabilities: [...snapshot.capabilities, "ride_minecart"] };
  const rideMinecart = { ...valid, action: "ride_minecart" };
  const minecartSnapshot = {
    ...minecartCapability,
    minecartTargets: [
      {
        targetId: "minecart_0123456789abcdef",
        networkId: "Default",
        destinationId: "BusStop",
        displayName: "Bus Stop",
        price: 0,
        stationX: 10,
        stationY: 10,
        targetLocation: "BusStop",
        targetTileX: 20,
        targetTileY: 12,
      },
    ],
  } as const;
  assert.equal(
    validateExecutionRequest(
      { ...rideMinecart, args: { x: 10, y: 10, expectedTargetId: "minecart_0123456789abcdef" } },
      minecartSnapshot,
      now,
    ),
    null,
  );
  for (const stale of [
    {
      args: { x: 10, y: 10, expectedTargetId: "minecart_deadbeefdeadbeef" },
      why: "a ride this snapshot never published",
    },
    { args: { x: 11, y: 10, expectedTargetId: "minecart_0123456789abcdef" }, why: "a published ride at another tile" },
  ] as const) {
    assert.equal(
      validateExecutionRequest({ ...rideMinecart, args: stale.args }, minecartSnapshot, now),
      null,
      `${stale.why} is the game thread's to refuse (minecart_target_changed), not a cached snapshot's`,
    );
    assert.equal(
      validateExecutionRequest({ ...rideMinecart, args: stale.args }, minecartCapability, now),
      null,
      `${stale.why}, against a snapshot that published no ride at all, still reaches the Mod`,
    );
  }
  assert.equal(
    validateExecutionRequest(
      { ...rideMinecart, args: { x: 10, y: 10, expectedTargetId: "not_a_minecart_id" } },
      minecartSnapshot,
      now,
    ),
    "invalid_args",
    "the selector's own wire shape is the envelope's, and that is still the Host's",
  );
  assert.equal(
    validateExecutionRequest({ ...rideMinecart, args: { x: 10, y: 10 } }, minecartSnapshot, now),
    "invalid_args",
  );
  assert.equal(
    validateExecutionRequest(
      { ...rideMinecart, args: { x: 10, y: 10, expectedTargetId: "minecart_0123456789abcdef", extra: 1 } },
      minecartSnapshot,
      now,
    ),
    "invalid_args",
  );
  const raftCapability = { ...snapshot, capabilities: [...snapshot.capabilities, "use_raft"] };
  const raftSnapshot = { ...raftCapability, raftTargets: [{ targetId: "raft_0123456789abcdef", x: 10, y: 11 }] };
  const useRaft = { ...valid, action: "use_raft" };
  assert.equal(validateExecutionRequest({ ...useRaft, args: { slot: 2, x: 10, y: 11 } }, raftSnapshot, now), null);
  assert.equal(
    validateExecutionRequest({ ...useRaft, args: { slot: 37, x: 10, y: 11 } }, raftSnapshot, now),
    "invalid_raft_target",
    "a slot no backpack has is still the envelope's to refuse",
  );
  assert.equal(
    validateExecutionRequest({ ...useRaft, args: { slot: 2, x: 10, y: 12 } }, raftSnapshot, now),
    null,
    "a water tile discovery never published is `raft_target_not_water`'s call on the live location, not a raftTargets lookup",
  );
  assert.equal(validateExecutionRequest({ ...valid, args: { x: -1, y: 12 } }, snapshot, now), "invalid_target_tile");
  assert.equal(validateExecutionRequest({ ...valid, args: { x: 11.5, y: 12 } }, snapshot, now), "invalid_target_tile");
  // The gateway no longer decides body actionability: `actionable: false` is exactly the state the modal
  // family exists for, and refusing here made `dismiss_modal`/`answer_dialogue` unreachable while a dialogue
  // was up. The Mod names the hold instead; the remedy for that name is asserted in
  // stardew-action-remedy.test.ts.
  assert.equal(
    validateExecutionRequest(valid, { ...snapshot, actionable: false }, now),
    null,
    "a held body must reach the Mod, which is the authority that can name what holds it",
  );
  const modalCapability = {
    ...snapshot,
    actionable: false,
    capabilities: [...snapshot.capabilities, "dismiss_modal", "answer_dialogue"],
  };
  assert.equal(
    validateExecutionRequest({ ...valid, action: "dismiss_modal", args: {} }, modalCapability, now),
    null,
    "the modal family is admitted precisely when actionable is false; blocking it there was the defect",
  );
  assert.equal(
    validateExecutionRequest(
      { ...valid, action: "answer_dialogue", args: { responseKey: "yes" } },
      modalCapability,
      now,
    ),
    null,
  );
  const equip = { ...valid, action: "equip_tool", args: { tool: "axe" } };
  assert.equal(validateExecutionRequest(equip, snapshot, now), "capability_not_declared");
  assert.equal(
    validateExecutionRequest(
      { ...equip, args: { tool: "bogus" } },
      { ...snapshot, capabilities: [...snapshot.capabilities, "equip_tool"] },
      now,
    ),
    "invalid_tool_selector",
  );
  assert.equal(
    validateExecutionRequest(
      { ...equip },
      { ...snapshot, capabilities: [...snapshot.capabilities, "equip_tool"] },
      now,
    ),
    null,
  );
  const tillSoil = { ...valid, action: "till_soil", args: { x: 10, y: 12, charge: 0 } };
  const waterCrop = {
    ...valid,
    action: "water_crop",
    args: { x: 10, y: 12, expectedTargetId: "crop_deadbeef", charge: 0 },
  };
  const refillWateringCan = {
    ...valid,
    action: "refill_watering_can",
    args: { slot: 4, x: 10, y: 12, expectedTargetId: "watering_can_refill_deadbeef" },
  };
  const harvestCrop = {
    ...valid,
    action: "harvest_crop",
    args: { x: 10, y: 12, expectedQualifiedItemId: "(O)24", expectedTargetId: "harvest_deadbeef" },
  };
  const pickupItem = {
    ...valid,
    action: "pickup_item",
    args: { x: 10, y: 12, expectedQualifiedItemId: "(O)388", expectedTargetId: "item_0_0_deadbeef" },
  };
  const plantSeed = {
    ...valid,
    action: "plant_seed",
    args: { slot: 2, x: 10, y: 12, expectedQualifiedItemId: "(O)472", expectedTargetId: "seed_deadbeef" },
  };
  assert.equal(
    validateExecutionRequest(plantSeed, { ...snapshot, capabilities: [...snapshot.capabilities, "plant_seed"] }, now),
    null,
  );
  assert.equal(
    validateExecutionRequest(
      { ...plantSeed, args: { ...plantSeed.args, unexpected: true } },
      { ...snapshot, capabilities: [...snapshot.capabilities, "plant_seed"] },
      now,
    ),
    "invalid_args",
  );
  const fertilizeTile = {
    ...valid,
    action: "fertilize_tile",
    args: { slot: 3, x: 10, y: 12, expectedQualifiedItemId: "(O)368", expectedTargetId: "fertilizer_deadbeef" },
  };
  assert.equal(
    validateExecutionRequest(
      { ...fertilizeTile, args: { ...fertilizeTile.args, unexpected: true } },
      { ...snapshot, capabilities: [...snapshot.capabilities, "fertilize_tile"] },
      now,
    ),
    "invalid_args",
  );
  const machineInspect = {
    ...valid,
    action: "machine_inspect",
    args: { x: 10, y: 12, expectedTargetId: "machine_deadbeef" },
  };
  const machineLoad = {
    ...valid,
    action: "machine_load",
    args: { slot: 5, x: 10, y: 12, expectedQualifiedItemId: "(O)433", expectedTargetId: "machine_deadbeef" },
  };
  const npcRelationship = {
    ...valid,
    action: "npc_relationship",
    args: { x: 10, y: 12, expectedTargetId: "npc_deadbeef" },
  };
  const petAnimal = { ...valid, action: "pet_animal", args: { x: 10, y: 12, expectedTargetId: "pet_deadbeef" } };
  const collectAnimalProduct = {
    ...valid,
    action: "collect_animal_product",
    args: { slot: 6, x: 10, y: 12, expectedTargetId: "animal_product_deadbeef" },
  };
  const feedAnimal = {
    ...valid,
    action: "feed_animal",
    args: { slot: 7, x: 10, y: 11, expectedTargetId: "feed_trough_deadbeef" },
  };
  const useItem = { ...valid, action: "use_item", args: { slot: 5, expectedQualifiedItemId: "(O)216" } };
  const breakRock = {
    ...valid,
    action: "break_rock",
    args: { slot: 4, x: 10, y: 12, expectedTargetId: "rock_source_deadbeef" },
  };
  assert.equal(
    validateExecutionRequest(breakRock, { ...snapshot, capabilities: [...snapshot.capabilities, "break_rock"] }, now),
    null,
  );
  assert.equal(
    validateExecutionRequest(
      { ...breakRock, args: { ...breakRock.args, unexpected: true } },
      { ...snapshot, capabilities: [...snapshot.capabilities, "break_rock"] },
      now,
    ),
    "invalid_args",
  );
  const digArtifactSpot = {
    ...valid,
    action: "dig_artifact_spot",
    args: { slot: 4, x: 10, y: 12, expectedTargetId: "artifact_spot_deadbeef" },
  };
  assert.equal(
    validateExecutionRequest(
      digArtifactSpot,
      { ...snapshot, capabilities: [...snapshot.capabilities, "dig_artifact_spot"] },
      now,
    ),
    null,
  );
  assert.equal(
    validateExecutionRequest(
      { ...digArtifactSpot, args: { ...digArtifactSpot.args, unexpected: true } },
      { ...snapshot, capabilities: [...snapshot.capabilities, "dig_artifact_spot"] },
      now,
    ),
    "invalid_args",
  );
  assert.equal(
    validateExecutionRequest(
      { ...digArtifactSpot, args: { ...digArtifactSpot.args, slot: 37 } },
      { ...snapshot, capabilities: [...snapshot.capabilities, "dig_artifact_spot"] },
      now,
    ),
    "invalid_dig_artifact_spot_target",
  );
  const artifactSnapshot = newEnvelope(
    "snapshot",
    scope,
    {
      ...snapshot,
      artifactSpotTargets: [
        {
          targetId: "artifact_spot_deadbeef",
          location: "Farm",
          x: 10,
          y: 12,
          qualifiedItemId: "(O)590",
          displayName: "Artifact Spot",
        },
      ],
      artifactSpotFarmSourceCount: 1,
    },
    "snapshot_artifact_01",
    now,
  );
  assert.equal(diagnoseBridgeMessage(artifactSnapshot, scope, now), "accepted");
  assert.equal(
    diagnoseBridgeMessage(
      { ...artifactSnapshot, payload: { ...artifactSnapshot.payload, artifactSpotFarmSourceCount: -1 } },
      scope,
      now,
    ),
    "invalid_snapshot:artifactSpotFarmSourceCount",
  );
  assert.equal(
    diagnoseBridgeMessage(
      { ...artifactSnapshot, payload: { ...artifactSnapshot.payload, artifactSpotFarmSourceCount: null } },
      scope,
      now,
    ),
    "accepted",
  );
  // The soil family's own omission count: a bounded slice of the actor's neighbourhood, and the one number that
  // says the family was truncated. A negative count is nonsense, null is "the family was not measured", and a
  // tilled row is a row - `hoeDirt: true` is the state the actor has to be able to read back.
  const soilSnapshot = newEnvelope(
    "snapshot",
    scope,
    {
      ...snapshot,
      soilTiles: [
        { x: 10, y: 12, blockX: 10, blockY: 12, blockW: 2, blockH: 1 },
        { x: 11, y: 12, blockX: 10, blockY: 12, blockW: 2, blockH: 1 },
      ],
      soilTilesOmitted: 0,
    },
    "snapshot_soil_01",
    now,
  );
  assert.equal(diagnoseBridgeMessage(soilSnapshot, scope, now), "accepted");
  assert.equal(
    diagnoseBridgeMessage({ ...soilSnapshot, payload: { ...soilSnapshot.payload, soilTilesOmitted: -1 } }, scope, now),
    "invalid_snapshot:soilTilesOmitted",
  );
  assert.equal(
    diagnoseBridgeMessage(
      { ...soilSnapshot, payload: { ...soilSnapshot.payload, soilTilesOmitted: null } },
      scope,
      now,
    ),
    "accepted",
  );
  // THE ANSWER TO "WHY IS THERE NO WATER" HAS TO SURVIVE THE WIRE TOO. `fishingAdmitsHere: true` with an empty
  // `waterTargets` is what day 2 of `.tmp/loop-1209-161905` saw on the Farm, and without this counter the two questions -
  // "this map has no fishable tile" and "every fishable tile has no approach a body can stand on" - share one reading.
  const waterSnapshot = newEnvelope(
    "snapshot",
    scope,
    { ...snapshot, waterTargets: [], waterTargetsOmitted: 3 },
    "snapshot_water_01",
    now,
  );
  assert.equal(diagnoseBridgeMessage(waterSnapshot, scope, now), "accepted");
  assert.equal(
    diagnoseBridgeMessage(
      { ...waterSnapshot, payload: { ...waterSnapshot.payload, waterTargetsOmitted: -1 } },
      scope,
      now,
    ),
    "invalid_snapshot:waterTargetsOmitted",
  );
  // The exclusion register: what discovery WITHHELD and why. `SNAPSHOT_FAMILY_RULES` is walked by BOTH the decision
  // path (`validateSnapshot`) and the diagnostic (`diagnoseSnapshot`), so one assertion here covers the two - a family
  // can no longer be validated in one and forgotten by the other.
  const exclusionSnapshot = newEnvelope(
    "snapshot",
    scope,
    {
      ...snapshot,
      discoveryExclusions: [{ family: "treeChopSourceTargets", reason: "already_tapped", count: 1 }],
      discoveryExclusionsOmitted: 0,
    },
    "snapshot_discovery_exclusions_01",
    now,
  );
  assert.equal(diagnoseBridgeMessage(exclusionSnapshot, scope, now), "accepted");
  // MEASURED AND NOTHING WITHHELD is an empty array, not an absent field: the two are different answers.
  assert.equal(
    diagnoseBridgeMessage(
      { ...exclusionSnapshot, payload: { ...exclusionSnapshot.payload, discoveryExclusions: [] } },
      scope,
      now,
    ),
    "accepted",
  );
  // A reason outside the closed vocabulary is refused, and the refusal names the entry it could not read.
  assert.equal(
    diagnoseBridgeMessage(
      {
        ...exclusionSnapshot,
        payload: {
          ...exclusionSnapshot.payload,
          discoveryExclusions: [{ family: "treeChopSourceTargets", reason: "mossy", count: 1 }],
        },
      },
      scope,
      now,
    ),
    "invalid_snapshot:discoveryExclusions:entry0:keys=family|reason|count",
  );
  // The family must be a wire field this snapshot can carry, so a row cannot explain a list nobody publishes.
  assert.equal(
    diagnoseBridgeMessage(
      {
        ...exclusionSnapshot,
        payload: {
          ...exclusionSnapshot.payload,
          discoveryExclusions: [{ family: "notAFamily", reason: "already_tapped", count: 1 }],
        },
      },
      scope,
      now,
    ),
    "invalid_snapshot:discoveryExclusions:entry0:keys=family|reason|count",
  );
  // A zero-count exclusion is not an exclusion, and an extra key is not a shape the wire declared.
  assert.equal(
    diagnoseBridgeMessage(
      {
        ...exclusionSnapshot,
        payload: {
          ...exclusionSnapshot.payload,
          discoveryExclusions: [{ family: "petTargets", reason: "petted_today", count: 0 }],
        },
      },
      scope,
      now,
    ),
    "invalid_snapshot:discoveryExclusions:entry0:keys=family|reason|count",
  );
  assert.equal(
    diagnoseBridgeMessage(
      { ...exclusionSnapshot, payload: { ...exclusionSnapshot.payload, discoveryExclusionsOmitted: -1 } },
      scope,
      now,
    ),
    "invalid_snapshot:discoveryExclusionsOmitted",
  );
  assert.equal(
    diagnoseBridgeMessage(
      {
        ...artifactSnapshot,
        payload: {
          ...artifactSnapshot.payload,
          // The Host validates the SHAPE of this id, not the native category: the
          // Mod's own predicate owns which ids a diggable artifact spot may have
          // (`(O)590` or `(O)SeedSpot`, Object.cs:1310), and a second hard-coded id
          // list here rejected the Mod's correct discovery. An empty token is still
          // refused, so the field stays a bounded typed identifier.
          artifactSpotTargets: [
            {
              targetId: "artifact_spot_deadbeef",
              location: "Farm",
              x: 10,
              y: 12,
              qualifiedItemId: "",
              displayName: "Artifact Spot",
            },
          ],
        },
      },
      scope,
      now,
    ),
    "invalid_snapshot:artifactSpotTargets",
  );
  const artifactResultSnapshot = newEnvelope(
    "snapshot",
    scope,
    {
      ...snapshot,
      artifactSpotResultTargets: [
        { targetId: "artifact_result_deadbeef", location: "Farm", x: 10, y: 12, crop: false, ground: true },
      ],
    },
    "snapshot_artifact_result_01",
    now,
  );
  assert.equal(diagnoseBridgeMessage(artifactResultSnapshot, scope, now), "accepted");
  const artifactResultTarget = {
    targetId: "artifact_result_deadbeef",
    location: "Farm",
    x: 10,
    y: 12,
    crop: false,
    ground: true,
  };
  for (const invalid of [
    { ...artifactResultTarget, crop: true },
    { ...artifactResultTarget, ground: false },
    { ...artifactResultTarget, unexpected: true },
    { ...artifactResultTarget, targetId: "not opaque" },
    (({ targetId: _targetId, ...withoutTargetId }) => withoutTargetId)(artifactResultTarget),
  ])
    assert.equal(
      diagnoseBridgeMessage(
        {
          ...artifactResultSnapshot,
          payload: { ...artifactResultSnapshot.payload, artifactSpotResultTargets: [invalid] },
        },
        scope,
        now,
      ),
      "invalid_snapshot:artifactSpotResultTargets",
    );
  const clearHoeDirt = {
    ...valid,
    action: "clear_hoedirt",
    args: { slot: 4, x: 10, y: 12, expectedTargetId: "hoedirt_deadbeef" },
  };
  assert.equal(
    validateExecutionRequest(
      clearHoeDirt,
      { ...snapshot, capabilities: [...snapshot.capabilities, "clear_hoedirt"] },
      now,
    ),
    null,
  );
  assert.equal(
    validateExecutionRequest(
      { ...clearHoeDirt, args: { ...clearHoeDirt.args, unexpected: true } },
      { ...snapshot, capabilities: [...snapshot.capabilities, "clear_hoedirt"] },
      now,
    ),
    "invalid_args",
  );
  assert.equal(
    validateExecutionRequest(
      { ...clearHoeDirt, args: { ...clearHoeDirt.args, slot: 37 } },
      { ...snapshot, capabilities: [...snapshot.capabilities, "clear_hoedirt"] },
      now,
    ),
    "invalid_clear_hoedirt_target",
  );
  const clearHoeDirtSnapshot = newEnvelope(
    "snapshot",
    scope,
    {
      ...snapshot,
      hoeDirtTargets: [{ targetId: "hoedirt_01", location: "Farm", x: 10, y: 12, watered: false, crop: false }],
    },
    "snapshot_hoedirt_01",
    now,
  );
  assert.equal(diagnoseBridgeMessage(clearHoeDirtSnapshot, scope, now), "accepted");
  assert.equal(
    diagnoseBridgeMessage(
      {
        ...clearHoeDirtSnapshot,
        payload: {
          ...clearHoeDirtSnapshot.payload,
          hoeDirtTargets: [
            { targetId: "hoedirt_01", location: "Farm", x: 10, y: 12, watered: false, crop: false, unexpected: true },
          ],
        },
      },
      scope,
      now,
    ),
    "invalid_snapshot:hoeDirtTargets:entry0:keys=targetId|location|x|y|watered|crop|unexpected",
  );
  assert.equal(
    diagnoseBridgeMessage(
      {
        ...clearHoeDirtSnapshot,
        payload: {
          ...clearHoeDirtSnapshot.payload,
          hoeDirtTargets: [{ targetId: "hoedirt_01", location: "Farm", x: 10, y: 12, watered: false, crop: true }],
        },
      },
      scope,
      now,
    ),
    "invalid_snapshot:hoeDirtTargets:entry0:keys=targetId|location|x|y|watered|crop",
  );
  const treeFirstHit = {
    ...valid,
    action: "tree_first_hit",
    args: { slot: 4, x: 10, y: 12, expectedTargetId: "tree_deadbeef" },
  };
  const chopTree = {
    ...valid,
    action: "chop_tree",
    args: { slot: 4, x: 10, y: 12, expectedTargetId: "tree_chop_deadbeef" },
  };
  assert.equal(
    validateExecutionRequest(chopTree, { ...snapshot, capabilities: [...snapshot.capabilities, "chop_tree"] }, now),
    null,
  );
  assert.equal(
    validateExecutionRequest(
      { ...chopTree, args: { ...chopTree.args, unexpected: true } },
      { ...snapshot, capabilities: [...snapshot.capabilities, "chop_tree"] },
      now,
    ),
    "invalid_args",
  );
  assert.equal(
    validateExecutionRequest(
      { ...chopTree, args: { ...chopTree.args, slot: 37 } },
      { ...snapshot, capabilities: [...snapshot.capabilities, "chop_tree"] },
      now,
    ),
    "invalid_chop_tree_target",
  );
  assert.equal(
    validateExecutionRequest(
      treeFirstHit,
      { ...snapshot, capabilities: [...snapshot.capabilities, "tree_first_hit"] },
      now,
    ),
    "unknown_action",
  );
  assert.equal(
    validateExecutionRequest(
      fertilizeTile,
      { ...snapshot, capabilities: [...snapshot.capabilities, "fertilize_tile"] },
      now,
    ),
    null,
  );
  assert.equal(
    validateExecutionRequest(
      { ...fertilizeTile, args: { ...fertilizeTile.args, expectedTargetId: "bad target" } },
      { ...snapshot, capabilities: [...snapshot.capabilities, "fertilize_tile"] },
      now,
    ),
    "invalid_fertilizer_target",
  );
  assert.equal(
    validateExecutionRequest(
      { ...plantSeed, args: { ...plantSeed.args, expectedTargetId: "bad target" } },
      { ...snapshot, capabilities: [...snapshot.capabilities, "plant_seed"] },
      now,
    ),
    "invalid_seed_target",
  );
  assert.equal(
    validateExecutionRequest(
      { ...plantSeed, args: { ...plantSeed.args, slot: 37 } },
      { ...snapshot, capabilities: [...snapshot.capabilities, "plant_seed"] },
      now,
    ),
    "invalid_seed_target",
  );
  assert.equal(
    validateExecutionRequest(
      { ...fertilizeTile, args: { ...fertilizeTile.args, expectedQualifiedItemId: "" } },
      { ...snapshot, capabilities: [...snapshot.capabilities, "fertilize_tile"] },
      now,
    ),
    "invalid_fertilizer_target",
  );
  assert.equal(
    validateExecutionRequest(
      machineInspect,
      { ...snapshot, capabilities: [...snapshot.capabilities, "machine_inspect"] },
      now,
    ),
    null,
  );
  assert.equal(
    validateExecutionRequest(
      { ...machineInspect, args: { ...machineInspect.args, expectedTargetId: "bad target" } },
      { ...snapshot, capabilities: [...snapshot.capabilities, "machine_inspect"] },
      now,
    ),
    "invalid_machine_target",
  );
  // A machine load travels: which inputs the machine takes, how many it consumes and WHICH backpack slot holds one are
  // all live native facts. Discovery publishes the FIRST acceptable slot and only while the machine is idle, so the Host
  // refusing any OTHER slot would refuse a load `ResolveLoadInput` performs. `MachineLoadRefusal` answers from the live
  // machine - `machine_load_unsupported_input` naming the inputs its own `Data/Machines` rows declare.
  const machineLoadCapability = { ...snapshot, capabilities: [...snapshot.capabilities, "machine_load"] };
  const machineLoadSnapshot = {
    ...machineLoadCapability,
    machineTargets: [
      {
        targetId: "machine_deadbeef",
        x: 10,
        y: 12,
        qualifiedItemId: "(BC)12",
        displayName: "Keg",
        readyForHarvest: false,
        minutesUntilReady: 0,
        loadInputSlot: 5,
        loadInputQualifiedItemId: "(O)433",
        loadInputStack: 5,
      },
      {
        targetId: "machine_fumacedeed",
        x: 11,
        y: 12,
        qualifiedItemId: "(BC)13",
        displayName: "Furnace",
        readyForHarvest: false,
        minutesUntilReady: 0,
        loadInputSlot: 2,
        loadInputQualifiedItemId: "(O)378",
        loadInputStack: 1,
      },
    ],
  } as const;
  assert.equal(validateExecutionRequest(machineLoad, machineLoadSnapshot, now), null);
  assert.equal(
    validateExecutionRequest(
      {
        ...machineLoad,
        args: { slot: 2, x: 11, y: 12, expectedQualifiedItemId: "(O)378", expectedTargetId: "machine_fumacedeed" },
      },
      machineLoadSnapshot,
      now,
    ),
    null,
    "a furnace's own row is as loadable as a Keg's",
  );
  // ...and each machine is free to take the other's input: what decides is the machine's own data on the game thread,
  // not a list of items this Host knows. A snapshot that published a pair is not evidence about what the machine takes
  // NOW, so the same payloads the row used to refuse above must reach the Mod.
  for (const [probe, why] of [
    [
      { ...machineLoad, args: { ...machineLoad.args, expectedQualifiedItemId: "(O)378" } },
      "the Keg row published the Keg's input, not the furnace's",
    ],
    [
      {
        ...machineLoad,
        args: { slot: 2, x: 11, y: 12, expectedQualifiedItemId: "(O)433", expectedTargetId: "machine_fumacedeed" },
      },
      "the furnace row published the furnace's input, not the Keg's",
    ],
    [
      { ...machineLoad, args: { ...machineLoad.args, expectedQualifiedItemId: "(O)472" } },
      "an item no published row offered",
    ],
    [{ ...machineLoad, args: { ...machineLoad.args, slot: 4 } }, "a slot other than the one discovery published"],
  ] as const) {
    assert.equal(
      validateExecutionRequest(probe, machineLoadSnapshot, now),
      null,
      `${why} is \`machine_load_unsupported_input\`'s answer from the live machine, not a cached row's`,
    );
  }
  // A malformed identity never travels into a native call, whatever the row says.
  assert.equal(
    validateExecutionRequest(
      { ...machineLoad, args: { ...machineLoad.args, expectedQualifiedItemId: "coffee beans" } },
      machineLoadSnapshot,
      now,
    ),
    "invalid_machine_load_target",
  );
  // A machine the snapshot no longer lists is the Mod's to refuse from the live world: an already-loaded machine is
  // "busy", and a re-sent request must reach the Mod so it can replay the receipt of the load that already ran.
  assert.equal(
    validateExecutionRequest(machineLoad, machineLoadCapability, now),
    null,
    "a snapshot with no machine rows says nothing about this machine; the Mod re-resolves it by its opaque id",
  );
  assert.equal(
    validateExecutionRequest(
      { ...machineLoad, args: { ...machineLoad.args, expectedTargetId: "machine_absentdeadbeef" } },
      machineLoadSnapshot,
      now,
    ),
    null,
    "a target the snapshot no longer lists is refused by the Mod from the live world, so a retry can reach its receipt",
  );
  assert.equal(
    validateExecutionRequest(
      { ...machineLoad, args: { ...machineLoad.args, unexpected: true } },
      machineLoadSnapshot,
      now,
    ),
    "invalid_args",
  );
  assert.equal(
    validateExecutionRequest(
      { ...valid, action: "collect_resource", args: { slot: 4, x: 10, y: 12, expectedTargetId: "resource_deadbeef" } },
      snapshot,
      now,
    ),
    "unknown_action",
  );
  assert.equal(
    validateExecutionRequest(
      npcRelationship,
      { ...snapshot, capabilities: [...snapshot.capabilities, "npc_relationship"] },
      now,
    ),
    null,
  );
  assert.equal(
    validateExecutionRequest(
      { ...npcRelationship, args: { ...npcRelationship.args, expectedTargetId: "bad target" } },
      { ...snapshot, capabilities: [...snapshot.capabilities, "npc_relationship"] },
      now,
    ),
    "invalid_npc_relationship_target",
  );
  assert.equal(
    validateExecutionRequest(petAnimal, { ...snapshot, capabilities: [...snapshot.capabilities, "pet_animal"] }, now),
    null,
  );
  assert.equal(
    validateExecutionRequest(
      { ...petAnimal, args: { ...petAnimal.args, expectedTargetId: "bad target" } },
      { ...snapshot, capabilities: [...snapshot.capabilities, "pet_animal"] },
      now,
    ),
    "invalid_pet_target",
  );
  assert.equal(
    validateExecutionRequest(
      collectAnimalProduct,
      { ...snapshot, capabilities: [...snapshot.capabilities, "collect_animal_product"] },
      now,
    ),
    null,
  );
  assert.equal(
    validateExecutionRequest(
      { ...collectAnimalProduct, args: { ...collectAnimalProduct.args, slot: 37 } },
      { ...snapshot, capabilities: [...snapshot.capabilities, "collect_animal_product"] },
      now,
    ),
    "invalid_animal_product_target",
  );
  assert.equal(
    validateExecutionRequest(
      { ...collectAnimalProduct, args: { ...collectAnimalProduct.args, expectedTargetId: "bad target" } },
      { ...snapshot, capabilities: [...snapshot.capabilities, "collect_animal_product"] },
      now,
    ),
    "invalid_animal_product_target",
  );
  assert.equal(
    validateExecutionRequest(feedAnimal, { ...snapshot, capabilities: [...snapshot.capabilities, "feed_animal"] }, now),
    null,
  );
  assert.equal(
    validateExecutionRequest(
      { ...feedAnimal, args: { ...feedAnimal.args, slot: 37 } },
      { ...snapshot, capabilities: [...snapshot.capabilities, "feed_animal"] },
      now,
    ),
    "invalid_feed_trough_target",
  );
  assert.equal(
    validateExecutionRequest(
      { ...feedAnimal, args: { ...feedAnimal.args, expectedTargetId: "bad target" } },
      { ...snapshot, capabilities: [...snapshot.capabilities, "feed_animal"] },
      now,
    ),
    "invalid_feed_trough_target",
  );
  assert.equal(
    validateExecutionRequest(useItem, { ...snapshot, capabilities: [...snapshot.capabilities, "use_item"] }, now),
    null,
  );
  assert.equal(
    validateExecutionRequest(
      { ...useItem, args: { ...useItem.args, slot: 37 } },
      { ...snapshot, capabilities: [...snapshot.capabilities, "use_item"] },
      now,
    ),
    "invalid_item_use_target",
  );
  assert.equal(
    validateExecutionRequest(
      { ...useItem, args: { ...useItem.args, expectedQualifiedItemId: "" } },
      { ...snapshot, capabilities: [...snapshot.capabilities, "use_item"] },
      now,
    ),
    "invalid_item_use_target",
  );
  assert.equal(
    validateExecutionRequest(pickupItem, { ...snapshot, capabilities: [...snapshot.capabilities, "pickup_item"] }, now),
    null,
  );
  // THE IDENTITY IS THE EXECUTOR'S. `pickup_item`'s own row declares `expectedTargetId` resolved at execution
  // (`FarmhandActionArgument.ResolvedAtExecution`), so the tile and the item are the whole call: the handler mints the
  // ground drop's identity from the LIVE tile and reports it as `targetId_source=resolved_at_execution`. Demanding the
  // key here was the wire refusing the call this action's own argument description teaches.
  assert.equal(
    validateExecutionRequest(
      { ...pickupItem, args: { x: 10, y: 12, expectedQualifiedItemId: "(O)388" } },
      { ...snapshot, capabilities: [...snapshot.capabilities, "pickup_item"] },
      now,
    ),
    null,
  );
  // AND THE ITEM IS STILL HERS: the omission that became legal is the identity alone.
  assert.equal(
    validateExecutionRequest(
      { ...pickupItem, args: { x: 10, y: 12 } },
      { ...snapshot, capabilities: [...snapshot.capabilities, "pickup_item"] },
      now,
    ),
    "invalid_args",
  );
  assert.equal(
    validateExecutionRequest(tillSoil, { ...snapshot, capabilities: [...snapshot.capabilities, "till_soil"] }, now),
    null,
  );
  const treeChopSnapshot = newEnvelope(
    "snapshot",
    scope,
    {
      ...snapshot,
      // A MATURE TREE AT TEN (Tree.cs:187/203), one point per swing: `health: 1` was a one-swing stub.
      treeChopSourceTargets: [
        {
          targetId: "tree_chop_01",
          location: "Farm",
          x: 10,
          y: 12,
          treeType: "Oak",
          growthStage: 5,
          health: 10,
          stump: false,
          moss: false,
          tapped: false,
          hasSeed: false,
          shakenToday: false,
        },
      ],
    },
    "snapshot_tree_chop_01",
    now,
  );
  assert.equal(diagnoseBridgeMessage(treeChopSnapshot, scope, now), "accepted");
  assert.equal(
    diagnoseBridgeMessage(
      {
        ...treeChopSnapshot,
        payload: {
          ...treeChopSnapshot.payload,
          treeChopSourceTargets: [
            {
              targetId: "tree_chop_01",
              location: "Farm",
              x: 10,
              y: 12,
              treeType: "",
              growthStage: 5,
              // THE ILLEGAL CASE IS A ROW THAT NAMES NO SPECIES. `health: 5` on a stump is a real reading now; an empty species
              // is the shape the schema refuses.
              // own reading - so the shape left to refuse is the one the schema refuses. Refusing 2 is what closed the
              // bridge on a real farm (2026-10-31, `invalid_snapshot:treeChopSourceTargets`).
              health: 10,
              stump: false,
              moss: false,
              tapped: false,
            },
          ],
        },
      },
      scope,
      now,
    ),
    "invalid_snapshot:treeChopSourceTargets",
  );
  const treeChopResultSnapshot = newEnvelope(
    "snapshot",
    scope,
    {
      ...snapshot,
      treeChopResultTargets: [
        {
          targetId: "tree_chop_result_01",
          location: "Farm",
          x: 10,
          y: 12,
          treeType: "Oak",
          health: 5,
          stump: true,
          moss: false,
          tapped: false,
        },
      ],
    },
    "snapshot_tree_chop_result_01",
    now,
  );
  assert.equal(diagnoseBridgeMessage(treeChopResultSnapshot, scope, now), "accepted");
  assert.equal(
    diagnoseBridgeMessage(
      {
        ...treeChopResultSnapshot,
        payload: {
          ...treeChopResultSnapshot.payload,
          treeChopResultTargets: [
            {
              targetId: "tree_chop_result_01",
              location: "Farm",
              x: 10,
              y: 12,
              treeType: "Oak",
              health: 4,
              stump: true,
              moss: false,
              tapped: false,
            },
          ],
        },
      },
      scope,
      now,
    ),
    "invalid_snapshot:treeChopResultTargets",
  );
  assert.equal(
    diagnoseBridgeMessage(
      {
        ...treeChopResultSnapshot,
        payload: {
          ...treeChopResultSnapshot.payload,
          treeChopResultTargets: [
            {
              targetId: "tree_chop_result_01",
              location: "Farm",
              x: 10,
              y: 12,
              treeType: "Oak",
              health: 5,
              stump: false,
              moss: false,
              tapped: false,
            },
          ],
        },
      },
      scope,
      now,
    ),
    "invalid_snapshot:treeChopResultTargets",
  );
  assert.equal(
    validateExecutionRequest(
      { ...tillSoil, args: { x: 10.5, y: 12, charge: 0 } },
      { ...snapshot, capabilities: [...snapshot.capabilities, "till_soil"] },
      now,
    ),
    "invalid_soil_target",
  );
  assert.equal(
    validateExecutionRequest(waterCrop, { ...snapshot, capabilities: [...snapshot.capabilities, "water_crop"] }, now),
    null,
  );
  assert.equal(
    validateExecutionRequest(
      refillWateringCan,
      { ...snapshot, capabilities: [...snapshot.capabilities, "refill_watering_can"] },
      now,
    ),
    null,
  );
  assert.equal(
    validateExecutionRequest(
      { ...refillWateringCan, args: { ...refillWateringCan.args, unexpected: true } },
      { ...snapshot, capabilities: [...snapshot.capabilities, "refill_watering_can"] },
      now,
    ),
    "invalid_args",
  );
  // THE CROP IS THE EXECUTOR'S, THE TILE AND THE CHARGE ARE HERS: `water_crop`'s row declares `expectedTargetId`
  // resolved at execution, so this is a request the wire admits and the handler answers by minting the crop from the LIVE
  // tile. The charge is still required, and its omission is the refusal below.
  assert.equal(
    validateExecutionRequest(
      { ...waterCrop, args: { x: 10, y: 12, charge: 0 } },
      { ...snapshot, capabilities: [...snapshot.capabilities, "water_crop"] },
      now,
    ),
    null,
  );
  assert.equal(
    validateExecutionRequest(
      { ...waterCrop, args: { x: 10, y: 12 } },
      { ...snapshot, capabilities: [...snapshot.capabilities, "water_crop"] },
      now,
    ),
    "invalid_args",
  );
  assert.equal(
    validateExecutionRequest(
      harvestCrop,
      { ...snapshot, capabilities: [...snapshot.capabilities, "harvest_crop"] },
      now,
    ),
    null,
  );
  assert.equal(
    validateExecutionRequest(
      { ...harvestCrop, args: { ...harvestCrop.args, expectedQualifiedItemId: "" } },
      { ...snapshot, capabilities: [...snapshot.capabilities, "harvest_crop"] },
      now,
    ),
    "invalid_harvest_target",
  );
});

test("protocol serialization rejects oversized, undefined, and circular values", () => {
  assert.throws(() => serializeBounded({ payload: "x".repeat(MAX_MESSAGE_BYTES + 1) }), /message_too_large/);
  assert.throws(() => serializeBounded(undefined), /message_not_serializable/);
  const circular: { self?: unknown } = {};
  circular.self = circular;
  assert.throws(() => serializeBounded(circular), /message_not_serializable/);
});

test("navigation read requests admit only the strict inspect and destination-search unions", () => {
  for (const payload of [
    { operation: "inspect_world_map", args: {} },
    { operation: "inspect_world_map", args: { nodeRef: "nr1_farm" } },
    { operation: "inspect_world_map", args: { cursor: "wc1_page2" } },
    { operation: "find_destination", args: { query: "Carpenter's Shop" } },
  ])
    assert.equal(
      validateBridgeMessage(newEnvelope("navigation_read_request", scope, payload, "nav_req", now), scope, now),
      null,
    );

  for (const payload of [
    { operation: "inspect_world_map", args: { nodeRef: "nr1_farm", cursor: "wc1_page2" } },
    { operation: "inspect_world_map", args: { extra: true } },
    { operation: "find_destination", args: { query: "" } },
    { operation: "find_destination", args: { query: "x".repeat(129) } },
    { operation: "find_destination", args: { query: "Farm", score: 1 } },
  ])
    assert.equal(
      validateBridgeMessage(newEnvelope("navigation_read_request", scope, payload, "nav_bad", now), scope, now),
      "invalid_navigation_read_request",
    );
});

test("navigation read results enforce the operation-independent exact wire union", () => {
  const baseNulls = { entries: null, nextCursor: null, candidates: null, destination: null, unlockState: null };
  const inspect = {
    status: "succeeded",
    reason: "world_map_observed",
    entries: [
      {
        label: "Farm",
        contextLabel: null,
        nodeRef: "nr1_farm",
        destination: { kind: "label", label: "Farm", ref: null },
      },
    ],
    nextCursor: "wc1_page2",
    candidates: null,
    destination: null,
    unlockState: null,
  };
  const resolved = {
    ...baseNulls,
    status: "resolved",
    reason: "exact_alias",
    destination: { kind: "ref", label: null, ref: "nr1_shop" },
    unlockState: "unknown",
  };
  const candidates = {
    ...baseNulls,
    status: "candidates",
    reason: "fuzzy_match",
    candidates: [
      {
        label: "Shop",
        contextLabel: "Town",
        destination: { kind: "ref", label: null, ref: null },
        unlockState: "unknown",
      },
    ],
  };
  for (const payload of [
    inspect,
    resolved,
    candidates,
    { ...baseNulls, status: "not_found", reason: "destination_not_found" },
    { ...baseNulls, status: "invalid", reason: "destination_search_invalid" },
    { ...baseNulls, status: "blocked", reason: "world_unavailable" },
  ])
    assert.equal(
      validateBridgeMessage(newEnvelope("navigation_read_result", scope, payload, "nav_result", now), scope, now),
      null,
    );

  const invalid = [
    { ...inspect, score: 1 },
    { ...inspect, entries: [{ ...inspect.entries[0], nodeRef: "bad ref" }] },
    { ...resolved, candidates: [] },
    { ...resolved, destination: { kind: "label", label: null, ref: null } },
    { ...candidates, candidates: Array.from({ length: 4 }, () => candidates.candidates[0]) },
    { ...candidates, candidates: [{ ...candidates.candidates[0], score: 0.5 }] },
    { ...baseNulls, status: "not_found", reason: "wrong_reason" },
  ];
  for (const payload of invalid)
    assert.equal(
      validateBridgeMessage(newEnvelope("navigation_read_result", scope, payload, "nav_invalid", now), scope, now),
      "invalid_navigation_read_result",
    );
});

test("body-program wire messages require exact bounded payloads", () => {
  const candidate = {
    programId: "program_01",
    nodes: [
      {
        nodeId: "node_01",
        actionId: "move_to_tile",
        arguments: { x: { type: "integer", canonicalValue: "5" } },
        dependsOn: [],
        bindings: {},
      },
    ],
  } as const;
  assert.equal(
    validateBridgeMessage(newEnvelope("program_submit", scope, candidate, "program_submit_01", now), scope, now),
    null,
  );
  assert.equal(
    validateBridgeMessage(
      newEnvelope("program_submit", scope, { ...candidate, nodes: [] }, "program_submit_01", now),
      scope,
      now,
    ),
    "invalid_body_program_request",
  );
  assert.equal(
    validateBridgeMessage(
      newEnvelope(
        "program_events_result",
        scope,
        {
          programId: "program_01",
          code: "found",
          nextCursor: 1,
          highWater: 1,
          events: [
            {
              cursor: 1,
              programId: "program_01",
              kind: "accepted",
              catalogRevision: 1,
              nodeId: null,
              nodeAttempt: null,
              atMs: 1200,
            },
          ],
        },
        "program_events_01",
        now,
      ),
      scope,
      now,
    ),
    null,
  );
  assert.equal(
    validateBridgeMessage(
      newEnvelope(
        "program_events_result",
        scope,
        {
          programId: "program_01",
          code: "found",
          nextCursor: 1,
          highWater: 1,
          events: [
            {
              cursor: -1,
              programId: "program_01",
              kind: "accepted",
              catalogRevision: 1,
              nodeId: null,
              nodeAttempt: null,
              atMs: 1200,
            },
          ],
        },
        "program_events_02",
        now,
      ),
      scope,
      now,
    ),
    "invalid_body_program_result",
  );
});

test("body-program candidate supports only the C# typed destination_selector representation", () => {
  const nodesFor = (destination: unknown) => ({
    programId: "program_01",
    nodes: [
      {
        nodeId: "node_01",
        actionId: "navigate_to_destination",
        arguments: { destination },
        dependsOn: [],
        bindings: {},
      },
    ],
  });
  const label = nodesFor({ type: "destination_selector", destination: { kind: "label", label: "Town" } });
  const ref = nodesFor({
    type: "destination_selector",
    destination: { kind: "ref", ref: "dr1_AAAAAAAAAAAAAAAAAAAAAA" },
  });
  for (const payload of [label, ref])
    assert.equal(
      validateBridgeMessage(newEnvelope("program_submit", scope, payload, "selector_submit_ok", now), scope, now),
      null,
    );

  for (const destination of [
    { type: "destination_selector", destination: { kind: "label", label: "" } },
    { type: "destination_selector", destination: { kind: "label", label: " Town" } },
    { type: "destination_selector", destination: { kind: "label", label: "Town " } },
    { type: "destination_selector", destination: { kind: "ref", ref: "bad_ref" } },
    { type: "destination_selector", destination: { kind: "ref", ref: "dr1_AAAAAAAAAAAAAAAAAAAAA!" } },
    { type: "destination_selector", destination: { kind: "label", label: "Town", extra: true } },
    { type: "destination_selector", destination: { kind: "label" } },
    { type: "destination_selector", canonicalValue: "Town" },
    { type: "destination_selector", destination: { kind: "gps", x: 1, y: 1 } },
    { type: "destination_selector" },
    { type: "integer", destination: { kind: "ref", ref: "dr1_AAAAAAAAAAAAAAAAAAAAAA" } },
    { type: "string", canonicalValue: null },
    { type: "destination_selector", destination: { kind: "ref", ref: "dr1_AAAAAAAAAAAAAAAAAA" } },
  ])
    assert.equal(
      validateBridgeMessage(
        newEnvelope("program_submit", scope, nodesFor(destination), "selector_submit_bad", now),
        scope,
        now,
      ),
      "invalid_body_program_request",
      JSON.stringify(destination),
    );
});

test("body-program candidate rejects more than 4 bindings per node, matching the C# wire and verifier bound", () => {
  const bindingsFor = (count: number) => {
    const bindings: Record<string, { nodeId: string; factName: string }> = {};
    for (let index = 0; index < count; index++) {
      bindings[`k${index}`] = { nodeId: "producer", factName: `f${index}` };
    }
    return bindings;
  };
  const candidate = (bindings: Record<string, { nodeId: string; factName: string }>) => ({
    programId: "program_01",
    nodes: [
      {
        nodeId: "node_01",
        actionId: "navigate_to_destination",
        arguments: {},
        dependsOn: [],
        bindings,
      },
    ],
  });

  assert.equal(
    validateBridgeMessage(
      newEnvelope("program_submit", scope, candidate(bindingsFor(4)), "binding_4_submit_ok", now),
      scope,
      now,
    ),
    null,
  );
  assert.equal(
    validateBridgeMessage(
      newEnvelope("program_submit", scope, candidate(bindingsFor(5)), "binding_5_submit_bad", now),
      scope,
      now,
    ),
    "invalid_body_program_request",
  );
});

test("body-program events result accepts an empty page above the event high-water", () => {
  assert.equal(
    validateBridgeMessage(
      newEnvelope(
        "program_events_result",
        scope,
        { programId: "program_01", code: "found", events: [], nextCursor: 100, highWater: 50 },
        "program_events_empty_above",
        now,
      ),
      scope,
      now,
    ),
    null,
  );
  assert.equal(
    validateBridgeMessage(
      newEnvelope(
        "program_events_result",
        scope,
        { programId: "program_01", code: "found", events: [], nextCursor: 0, highWater: 0 },
        "program_events_empty_at",
        now,
      ),
      scope,
      now,
    ),
    null,
  );
});

test("body-program submit result preserves embedded verification and admits the C# 64-diagnostic bound", () => {
  const diagnostics = Array.from({ length: 64 }, (_, index) => ({
    severity: "error",
    code: "diagnostic",
    nodeId: null,
    path: `$.nodes[${index}]`,
    message: `problem ${index}`,
  }));
  assert.equal(
    validateBridgeMessage(
      newEnvelope(
        "program_submit_result",
        scope,
        {
          code: "rejected",
          verification: {
            accepted: false,
            catalogRevision: 1,
            diagnostics: [
              ...diagnostics,
              { severity: "error", code: "diagnostic", nodeId: null, path: "node", message: "x" },
            ],
          },
          snapshot: null,
        },
        "submit_verify_65",
        now,
      ),
      scope,
      now,
    ),
    "invalid_body_program_result",
  );
  assert.equal(
    validateBridgeMessage(
      newEnvelope(
        "program_submit_result",
        scope,
        { code: "rejected", verification: { accepted: false, catalogRevision: 1, diagnostics }, snapshot: null },
        "submit_verify_64",
        now,
      ),
      scope,
      now,
    ),
    null,
  );
});

test("body-program destination selector labels enforce NFC canonicalization like C# IsPlayerText", () => {
  const candidate = (label: string) => ({
    programId: "program_01",
    nodes: [
      {
        nodeId: "node_01",
        actionId: "navigate_to_destination",
        arguments: { destination: { type: "destination_selector", destination: { kind: "label", label } } },
        dependsOn: [],
        bindings: {},
      },
    ],
  });
  // Already-canonicalized precomposed NFC label is exchangeable, exactly as C# ReadPlayerText admits it.
  assert.equal(
    validateBridgeMessage(
      newEnvelope("program_submit", scope, candidate("Caf\u00e9"), "selector_nfc", now),
      scope,
      now,
    ),
    null,
  );
  // Decomposed FormD label is not NFC-canonical, so the C# ingress rejects it; the Host must fail closed too.
  assert.equal(
    validateBridgeMessage(
      newEnvelope("program_submit", scope, candidate("Cafe\u0301"), "selector_decomposed", now),
      scope,
      now,
    ),
    "invalid_body_program_request",
  );
});

test("body-program status snapshot node arrays freeze at the C# MaximumNodes bound", () => {
  // The bound is the READ-BACK corruption bound on a journal this product could have written (256), not 16. It was 16,
  // which refused a perfectly ordinary 17-node plan. See the C# `MaximumNodes` declaration for the measurement: 8 of 26
  // programs in one run sat exactly on 16 and none was larger, and 31 of 117 historical `plan_work` calls used the
  // `isFull` guard that bound published to the model.
  const snapshot = (count: number) => ({
    programId: "program_01",
    state: "active",
    catalogRevision: 1,
    stopEpoch: 0,
    eventHighWater: 0,
    nodes: Array.from({ length: count }, (_, index) => ({
      nodeId: `node_${index.toString().padStart(2, "0")}`,
      state: "pending",
      nodeAttempt: 1,
      admissionAttempt: 1,
      actionId: "move_to_tile",
    })),
  });
  const atBound = snapshot(MAX_BODY_PROGRAM_NODES);
  const pastBound = snapshot(MAX_BODY_PROGRAM_NODES + 1);

  assert.equal(
    validateBridgeMessage(
      newEnvelope(
        "program_status_result",
        scope,
        { code: "found", snapshot: atBound, programs: null, programCount: 1 },
        "status_at",
        now,
      ),
      scope,
      now,
    ),
    null,
    "a plan AT the bound is an ordinary plan",
  );
  assert.equal(
    validateBridgeMessage(
      newEnvelope(
        "program_status_result",
        scope,
        { code: "found", snapshot: pastBound, programs: null, programCount: 1 },
        "status_past",
        now,
      ),
      scope,
      now,
    ),
    "invalid_body_program_result",
    "past the bound is a peer that could not have written this journal",
  );
  assert.equal(
    validateBridgeMessage(
      newEnvelope(
        "program_submit_result",
        scope,
        {
          code: "accepted",
          verification: { accepted: true, catalogRevision: 1, diagnostics: [] },
          snapshot: pastBound,
        },
        "submit_past",
        now,
      ),
      scope,
      now,
    ),
    "invalid_body_program_result",
  );
});

test("body-program node status carries a failure code, and only as a code", () => {
  const snapshot = (node: Record<string, unknown>) => ({
    programId: "program_01",
    state: "failed",
    catalogRevision: 1,
    stopEpoch: 0,
    eventHighWater: 0,
    nodes: [
      { nodeId: "node_01", state: "failed", nodeAttempt: 1, admissionAttempt: 1, actionId: "till_soil", ...node },
    ],
  });
  const verdict = (node: Record<string, unknown>) =>
    validateBridgeMessage(
      newEnvelope(
        "program_status_result",
        scope,
        { code: "found", snapshot: snapshot(node), programs: null, programCount: 1 },
        "status_cause",
        now,
      ),
      scope,
      now,
    );
  // The reason a dispatched node did not succeed must reach the Host, or the model reads a bare `failed`.
  assert.equal(verdict({ failureCode: "door_out_of_range" }), null);
  assert.equal(verdict({ rejectionCode: "policy_denied" }), null);
  assert.equal(verdict({}), null, "a node with no recorded cause keeps the shape it always had");
  // Prose is not a code (ADR-006 :163), and an unexplained extra key is still refused.
  assert.equal(verdict({ failureCode: "Door Out Of Range" }), "invalid_body_program_result");
  assert.equal(verdict({ failureExplanation: "far from the door" }), "invalid_body_program_result");
});

test("a node's evicted addresses reach the Host, on the states that proved an effect and nowhere else", () => {
  // The Mod publishes them (`BridgeBodyProgramNodeStatus.Evicted`, the journal's `BodyProgramJournalNode.Evicted`
  // verbatim) and `fact-brief.ts#provedGoneTargets` subtracts them from the reading in hand. This validator's optional-key
  // list carried `chore` and not `evicted`, so a `program_status_result` for a programme with ANY eviction was refused
  // `invalid_body_program_result` and `local-stardew-bridge` closed the transport on it - every fact after that frame
  // lost, for a field the Mod had already validated. `check-cross-language-wire-parity.mjs` is the gate over that class;
  // this is the acceptance it reads from, exercised on this side's own validator.
  const snapshot = (node: Record<string, unknown>) => ({
    programId: "program_01",
    state: "succeeded",
    catalogRevision: 1,
    stopEpoch: 0,
    eventHighWater: 0,
    nodes: [
      { nodeId: "node_01", state: "succeeded", nodeAttempt: 1, admissionAttempt: 1, actionId: "till_soil", ...node },
    ],
  });
  const verdict = (node: Record<string, unknown>) =>
    validateBridgeMessage(
      newEnvelope(
        "program_status_result",
        scope,
        { code: "found", snapshot: snapshot(node), programs: null, programCount: 1 },
        "status_evicted",
        now,
      ),
      scope,
      now,
    );
  // An opaque row id and a tile are the two spellings of ONE address space, and a `for_each` pass unions its rows here.
  assert.equal(verdict({ evicted: ["rock_source_d94198ebf7480082"] }), null);
  assert.equal(verdict({ evicted: ["62:19", "-3:0"] }), null, "a tile address is signed and has no leading zero");
  assert.equal(verdict({ evicted: null }), null, "null is the node that proved no row gone");
  assert.equal(verdict({}), null, "an absent field keeps the shape it always had");
  // A list of strings that happens to work is the `key=val;` form this field replaced: an entry that is not an address is
  // refused HERE, rather than thrown at a renderer by the reader that subtracts it.
  assert.equal(verdict({ evicted: ["(O)472"] }), "invalid_body_program_result");
  assert.equal(verdict({ evicted: ["62:019"] }), "invalid_body_program_result");
  assert.equal(verdict({ evicted: "62:19" }), "invalid_body_program_result");
  // The state rule `chore` rides too: a node that proved nothing took nothing out of the world.
  assert.equal(
    validateBridgeMessage(
      newEnvelope(
        "program_status_result",
        scope,
        {
          code: "found",
          snapshot: {
            ...snapshot({}),
            nodes: [
              {
                nodeId: "node_01",
                state: "failed",
                nodeAttempt: 1,
                admissionAttempt: 1,
                actionId: "till_soil",
                evicted: ["62:19"],
              },
            ],
          },
          programs: null,
          programCount: 1,
        },
        "status_evicted_state",
        now,
      ),
      scope,
      now,
    ),
    "invalid_body_program_result",
  );
});

test("body-program node states the journal settles nodes in are admitted, and an unmapped name is not", () => {
  // The Mod settles 30 of the 154 nodes in one measured run as `skipped_dependency` (a dependency never became what the
  // node needed) and one as `abandoned` (dispatched, outcome permanently unknown). Neither name was on the wire, so
  // `BridgeSession.ToWire` folded both into `recovery_required` - the state that means something else - and the run's
  // bundle recorded 31 recovery nodes against a journal that held none. These are the names that fix that; the
  // `body_program_node_state_unmapped:<state>` spelling is the Mod's fail-closed answer for a value it cannot name, and
  // it must never be admitted here or the name would travel as a condition.
  const state = (wire: string) =>
    validateBridgeMessage(
      newEnvelope(
        "program_status_result",
        scope,
        {
          code: "found",
          snapshot: {
            programId: "program_01",
            state: "failed",
            catalogRevision: 1,
            stopEpoch: 0,
            eventHighWater: 0,
            nodes: [{ nodeId: "node_02", state: wire, nodeAttempt: 0, admissionAttempt: 0, actionId: "till_soil" }],
          },
          programs: null,
          programCount: 1,
        },
        "status_state",
        now,
      ),
      scope,
      now,
    );
  assert.equal(state("skipped_dependency"), null);
  assert.equal(state("abandoned"), null);
  assert.equal(state("body_program_node_state_unmapped:99"), "invalid_body_program_result");
  assert.equal(state("recovered"), "invalid_body_program_result", "a state the Mod cannot settle stays refused");
});

test("body-program node attempt counters align to the C# Int32 wire fields", () => {
  const snapshot = (nodeAttempt: number, admissionAttempt: number) => ({
    programId: "program_01",
    state: "active",
    catalogRevision: 1,
    stopEpoch: 0,
    eventHighWater: 0,
    nodes: [{ nodeId: "node_01", state: "running", nodeAttempt, admissionAttempt, actionId: "move_to_tile" }],
  });
  const eventResult = (nodeAttempt: number | null) => ({
    programId: "program_01",
    code: "found",
    nextCursor: 1,
    highWater: 1,
    events: [
      {
        cursor: 1,
        programId: "program_01",
        kind: "native_dispatch",
        catalogRevision: 1,
        nodeId: null,
        nodeAttempt,
        atMs: 1200,
      },
    ],
  });
  assert.equal(
    validateBridgeMessage(
      newEnvelope(
        "program_status_result",
        scope,
        { code: "found", snapshot: snapshot(2_147_483_647, 2_147_483_647), programs: null, programCount: 1 },
        "int32_max_status",
        now,
      ),
      scope,
      now,
    ),
    null,
  );
  assert.equal(
    validateBridgeMessage(
      newEnvelope(
        "program_status_result",
        scope,
        { code: "found", snapshot: snapshot(2_147_483_648, 1), programs: null, programCount: 1 },
        "int32_over_node_status",
        now,
      ),
      scope,
      now,
    ),
    "invalid_body_program_result",
  );
  assert.equal(
    validateBridgeMessage(
      newEnvelope(
        "program_status_result",
        scope,
        { code: "found", snapshot: snapshot(1, 2_147_483_648), programs: null, programCount: 1 },
        "int32_over_admission_status",
        now,
      ),
      scope,
      now,
    ),
    "invalid_body_program_result",
  );
  assert.equal(
    validateBridgeMessage(
      newEnvelope("program_events_result", scope, eventResult(2_147_483_647), "int32_max_event", now),
      scope,
      now,
    ),
    null,
  );
  assert.equal(
    validateBridgeMessage(
      newEnvelope("program_events_result", scope, eventResult(2_147_483_648), "int32_over_event", now),
      scope,
      now,
    ),
    "invalid_body_program_result",
  );
});

test("snapshot admits chest entity state and rejects malformed containers", () => {
  const chest = {
    chestId: "chest_0123456789abcdef",
    x: 4,
    y: 5,
    displayName: "Chest",
    isFridge: false,
    // Three items, which is the point: a container reports its contents whole, and nothing here may shorten them.
    items: [
      { slot: 0, qualifiedItemId: "(O)24", displayName: "Parsnip", stack: 5 },
      { slot: 3, qualifiedItemId: "(O)388", displayName: "Wood", stack: 40 },
      { slot: 11, qualifiedItemId: "(O)390", displayName: "Stone", stack: 7 },
    ],
  };
  const basePayload: Snapshot = {
    revision: 5,
    location: "Farm",
    tile: { x: 10, y: 11 },
    discoveryRadius: 6,
    stamina: 270,
    exhausted: false,
    health: 100,
    actionable: true,
    capabilities: ["chest_store", "chest_retrieve"],
    catalogRevision: 1,
    enabledActionIds: ["chest_store", "chest_retrieve"],
    presentationLocale: "en-US",
    timeOfDay: 600,
    dayOfMonth: 1,
    seasonIndex: 0,
    year: 1,
    weather: "sunny",
    activeExecution: null,
    chests: [chest],
  };
  const base = newEnvelope("snapshot", scope, basePayload, "chest_snapshot_01", now);
  assert.equal(diagnoseBridgeMessage(base, scope, now), "accepted");
  assert.equal(validateBridgeMessage(base, scope, now), null);

  const refused = (payload: Record<string, unknown>) =>
    diagnoseBridgeMessage({ ...base, payload: { ...basePayload, ...payload } }, scope, now);
  // EVERY item is checked, not a prefix of them: the last item is as much the container's state as the first, so a
  // malformed entry at any index is a named refusal. Checking only the head is how a bounded family silently becomes
  // a family that describes part of a container.
  for (const index of [0, 1, 2])
    for (const broken of [{ qualifiedItemId: "" }, { stack: 0 }, { slot: -1 }, { unexpected: true }]) {
      const items = chest.items.map((item, at) => (at === index ? { ...item, ...broken } : item));
      assert.equal(
        refused({ chests: [{ ...chest, items }] }),
        "invalid_snapshot:chests",
        `item ${index} with ${JSON.stringify(broken)} was admitted`,
      );
    }
  // The number of ITEMS is not bounded by anything the Host declares, not even by the family's own container cap:
  // the cap bounds how many containers arrive, and a container that holds more than that still arrives whole. This
  // is the invariant the ruling names, so it is asserted rather than left to the cap's comment.
  const crowded = Array.from({ length: 80 }, (_, slot) => ({
    slot,
    qualifiedItemId: `(O)${100 + slot}`,
    displayName: `Item ${slot}`,
    stack: 1,
  }));
  assert.equal(refused({ chests: [{ ...chest, items: crowded }] }), "accepted");
  // A container is an entity, so each half of it is checked and named: the tile, the identity, the contents' own
  // shape, and an unexpected member on either level.
  assert.equal(refused({ chests: [{ ...chest, x: 4000 }] }), "invalid_snapshot:chests");
  assert.equal(refused({ chests: [{ ...chest, chestId: "" }] }), "invalid_snapshot:chests");
  assert.equal(refused({ chests: [{ ...chest, items: undefined }] }), "invalid_snapshot:chests");
  assert.equal(refused({ chests: [{ ...chest, unexpected: true }] }), "invalid_snapshot:chests");
  // An empty container is a container that holds nothing - a fact, not an absence.
  assert.equal(refused({ chests: [{ ...chest, items: [] }] }), "accepted");
  // The retired flattened families are gone from the wire, so one arriving is an unexpected key, by name.
  assert.equal(
    refused({ chestStoreTargets: [{ targetId: "chest_0123456789abcdef", x: 4, y: 5 }] }),
    "invalid_snapshot:unexpected_keys:chestStoreTargets",
  );
  assert.equal(
    refused({ chestRetrieveTargets: [{ targetId: "chest_0123456789abcdef", x: 4, y: 5 }] }),
    "invalid_snapshot:unexpected_keys:chestRetrieveTargets",
  );
  // The withheld counts existed only to admit the cross product's truncation; they are gone with it.
  assert.equal(refused({ withheldChestStoreTargets: 3 }), "invalid_snapshot:unexpected_keys:withheldChestStoreTargets");
  assert.equal(
    refused({ withheldChestRetrieveTargets: 3 }),
    "invalid_snapshot:unexpected_keys:withheldChestRetrieveTargets",
  );
  assert.equal(refused({ chests: undefined }), "accepted");
});

test("snapshot admits a felled tree in the one tree family and rejects malformed rows", () => {
  const basePayload: Snapshot = {
    ...snapshot,
    revision: 6,
    tile: { x: 12, y: 13 },
    capabilities: ["chop_tree"],
    enabledActionIds: ["chop_tree"],
    activeExecution: null,
    treeChopSourceTargets: [
      {
        targetId: "tree_stump_0123456789abcdef",
        location: "Farm",
        x: 12,
        y: 13,
        treeType: "Tree",
        growthStage: 5,
        health: 5,
        stump: true,
        moss: false,
        tapped: false,
        hasSeed: false,
        shakenToday: false,
      },
    ],
  };
  const base = newEnvelope("snapshot", scope, basePayload, "stump_snapshot_01", now);
  assert.equal(diagnoseBridgeMessage(base, scope, now), "accepted");
  assert.equal(
    diagnoseBridgeMessage(
      {
        ...base,
        payload: {
          ...basePayload,
          // THE ILLEGAL CASE IS A ROW THAT NAMES NO SPECIES: `health: 5` on a stump is a real reading now, and the shape
          // the schema refuses is an empty species.
          treeChopSourceTargets: [
            { ...(basePayload.treeChopSourceTargets as unknown as { treeType: string }[])[0]!, treeType: "" },
          ],
        },
      },
      scope,
      now,
    ),
    "invalid_snapshot:treeChopSourceTargets",
  );
  assert.equal(
    diagnoseBridgeMessage({ ...base, payload: { ...basePayload, treeChopSourceTargets: undefined } }, scope, now),
    "accepted",
  );
});

test("snapshot admits treeSaplingTargets and rejects malformed rows", () => {
  const basePayload: Snapshot = {
    revision: 7,
    location: "Farm",
    tile: { x: 4, y: 5 },
    discoveryRadius: 6,
    stamina: 270,
    exhausted: false,
    health: 100,
    actionable: true,
    capabilities: ["plant_sapling"],
    catalogRevision: 1,
    enabledActionIds: ["plant_sapling"],
    presentationLocale: "en-US",
    timeOfDay: 600,
    dayOfMonth: 1,
    seasonIndex: 0,
    year: 1,
    weather: "sunny",
    activeExecution: null,
    treeSaplingTargets: [
      {
        targetId: "tree_sapling_0123456789abcdef",
        slot: 2,
        x: 4,
        y: 5,
        qualifiedItemId: "(O)309",
        displayName: "Acorn",
      },
    ],
  };
  const base = newEnvelope("snapshot", scope, basePayload, "sapling_snapshot_01", now);
  assert.equal(diagnoseBridgeMessage(base, scope, now), "accepted");
  assert.equal(
    diagnoseBridgeMessage(
      {
        ...base,
        payload: {
          ...basePayload,
          treeSaplingTargets: [
            {
              targetId: "tree_sapling_0123456789abcdef",
              slot: 99,
              x: 4,
              y: 5,
              qualifiedItemId: "(O)309",
              displayName: "Acorn",
            },
          ],
        },
      },
      scope,
      now,
    ),
    "invalid_snapshot:treeSaplingTargets",
  );
  assert.equal(
    diagnoseBridgeMessage({ ...base, payload: { ...basePayload, treeSaplingTargets: undefined } }, scope, now),
    "accepted",
  );
});

test("snapshot validates Cask target identity and held-object projection", () => {
  const basePayload: Snapshot = {
    ...snapshot,
    capabilities: ["clear_cask"],
    enabledActionIds: ["clear_cask"],
    caskTargets: [
      {
        targetId: "cask_0123456789abcdef",
        location: "Farm",
        x: 6,
        y: 7,
        hasHeldObject: false,
        heldQualifiedItemId: null,
      },
    ],
  };
  const base = newEnvelope("snapshot", scope, basePayload, "cask_snapshot_01", now);
  assert.equal(diagnoseBridgeMessage(base, scope, now), "accepted");
  assert.equal(
    diagnoseBridgeMessage(
      { ...base, payload: { ...basePayload, caskTargets: [{ ...basePayload.caskTargets![0]!, hasHeldObject: true }] } },
      scope,
      now,
    ),
    "invalid_snapshot:caskTargets",
  );
  assert.equal(
    diagnoseBridgeMessage(
      {
        ...base,
        payload: { ...basePayload, caskTargets: [{ ...basePayload.caskTargets![0]!, heldQualifiedItemId: "(O)348" }] },
      },
      scope,
      now,
    ),
    "accepted",
  );
});

test("snapshot validates Cask target identity and held-object projection", () => {
  const basePayload: Snapshot = {
    ...snapshot,
    capabilities: ["clear_cask"],
    enabledActionIds: ["clear_cask"],
    caskTargets: [
      {
        targetId: "cask_0123456789abcdef",
        location: "Farm",
        x: 6,
        y: 7,
        hasHeldObject: false,
        heldQualifiedItemId: null,
      },
    ],
  };
  const base = newEnvelope("snapshot", scope, basePayload, "cask_snapshot_01", now);
  assert.equal(diagnoseBridgeMessage(base, scope, now), "accepted");
  assert.equal(
    diagnoseBridgeMessage(
      { ...base, payload: { ...basePayload, caskTargets: [{ ...basePayload.caskTargets![0]!, hasHeldObject: true }] } },
      scope,
      now,
    ),
    "invalid_snapshot:caskTargets",
  );
  assert.equal(
    diagnoseBridgeMessage(
      {
        ...base,
        payload: { ...basePayload, caskTargets: [{ ...basePayload.caskTargets![0]!, heldQualifiedItemId: "(O)348" }] },
      },
      scope,
      now,
    ),
    "accepted",
  );
});

test("snapshot admits weedTargets/cropTargets (including scythe and dead state) and rejects malformed rows", () => {
  const basePayload: Snapshot = {
    revision: 8,
    location: "Farm",
    tile: { x: 6, y: 7 },
    discoveryRadius: 6,
    stamina: 270,
    exhausted: false,
    health: 100,
    actionable: true,
    capabilities: ["cut_weeds", "harvest_crop"],
    catalogRevision: 1,
    enabledActionIds: ["cut_weeds", "harvest_crop"],
    presentationLocale: "en-US",
    timeOfDay: 600,
    dayOfMonth: 1,
    seasonIndex: 0,
    year: 1,
    weather: "sunny",
    activeExecution: null,
    weedTargets: [{ targetId: "weed_0123456789abcdef", location: "Farm", x: 6, y: 7, health: 1 }],
    cropTargets: [
      {
        targetId: "crop_0123456789abcdef",
        x: 6,
        y: 7,
        cropId: "wheat",
        qualifiedHarvestItemId: "(O)262",
        displayName: "Wheat",
        regrowsAfterHarvest: false,
        readyForHarvest: true,
        dead: false,
        harvestMethod: "scythe",
      },
    ],
  };
  const base = newEnvelope("snapshot", scope, basePayload, "weed_snapshot_01", now);
  assert.equal(diagnoseBridgeMessage(base, scope, now), "accepted");
  assert.equal(
    diagnoseBridgeMessage(
      {
        ...base,
        payload: {
          ...basePayload,
          weedTargets: [{ targetId: "weed_0123456789abcdef", location: "Farm", x: 6, y: 7, health: -1 }],
        },
      },
      scope,
      now,
    ),
    "invalid_snapshot:weedTargets",
  );
  const malformedCrop = diagnoseBridgeMessage(
    {
      ...base,
      payload: {
        ...basePayload,
        cropTargets: [
          {
            targetId: "crop_0123456789abcdef",
            x: 6,
            y: 7,
            cropId: "wheat",
            qualifiedHarvestItemId: "",
            displayName: "Wheat",
            regrowsAfterHarvest: false,
          },
        ],
      },
    },
    scope,
    now,
  );
  // The refusal names the field and then the detail of why (`entry0:keys=...`), so the assertion is on the FIELD: a row
  // whose `qualifiedHarvestItemId` is the empty string is refused as a `cropTargets` row, not absorbed as a valid one.
  assert.match(malformedCrop ?? "", /^invalid_snapshot:cropTargets/u);
  assert.equal(
    diagnoseBridgeMessage(
      { ...base, payload: { ...basePayload, weedTargets: undefined, cropTargets: undefined } },
      scope,
      now,
    ),
    "accepted",
  );
});

test("observe_scene result admits tree and animal affordance kinds and still rejects unknown kinds", () => {
  const sceneFor = (kind: "tree" | "animal", actionHint: string | null) =>
    newEnvelope(
      "observe_scene_result",
      scope,
      {
        observationId: "so1_DENSEABCDEFG01",
        currentLocation: "Farm",
        currentRegion: "Farm",
        affordances: [
          {
            ref: "sr1_dense0abcdefghij",
            kind,
            name: kind === "tree" ? "Tree" : "Cluck",
            distance: 2,
            direction: "East",
            actionHint,
          },
        ],
        summary: "1 actionable objects visible in Farm.",
        partial: false,
        truncatedReason: null,
        ground: null,
      },
      `observe_scene_${kind}_01`,
      now,
    );
  // diagnoseBridgeMessage returns null on acceptance; a non-null string names the rejection.
  assert.equal(diagnoseBridgeMessage(sceneFor("tree", "chop_tree"), scope, now), null);
  assert.equal(diagnoseBridgeMessage(sceneFor("animal", "collect_animal_product"), scope, now), null);
  assert.equal(diagnoseBridgeMessage(sceneFor("animal", null), scope, now), null);
  // A kind the Mod cannot emit must stay rejected even if it looks plausible.
  // This assertion used `weed`, which is now a registered kind, so it had been
  // masked by the stale `"accepted"` expectation above and never actually ran.
  const unregisteredDenseKind = newEnvelope(
    "observe_scene_result",
    scope,
    {
      observationId: "so1_DENSEABCDEFG02",
      currentLocation: "Farm",
      currentRegion: "Farm",
      affordances: [
        {
          ref: "sr1_dense0abcdefghij",
          kind: "seed_packet",
          name: "Seed Packet",
          distance: 2,
          direction: "East",
          actionHint: null,
        },
      ],
      summary: "1 actionable objects visible in Farm.",
      partial: false,
      truncatedReason: null,
      ground: null,
    },
    "observe_scene_weed_01",
    now,
  );
  assert.equal(diagnoseBridgeMessage(unregisteredDenseKind, scope, now), "invalid_observe_scene_result");
});

test("observe_scene result admits reachable as true, false, null or absent, and rejects a non-boolean", () => {
  const sceneFor = (reachable: boolean | null | undefined) =>
    newEnvelope(
      "observe_scene_result",
      scope,
      {
        observationId: "so1_REACHAB1E0001",
        currentLocation: "Farm",
        currentRegion: "Farm",
        affordances: [
          {
            ref: "sr1_AAAAAAAAAAAAAAAA",
            kind: "crop",
            name: "Crop",
            distance: 1,
            direction: "East",
            actionHint: null,
            ...(reachable === undefined ? {} : { reachable }),
          },
        ],
        summary: "1 actionable objects visible in Farm.",
        partial: false,
        truncatedReason: null,
        ground: null,
      },
      "observe_scene_reach_01",
      now,
    );
  // The field is tri-state and OPTIONAL: the whole point is the difference between false (a measured no) and
  // ABSENT or null (nobody measured). A non-boolean is still refused.
  assert.equal(diagnoseBridgeMessage(sceneFor(true), scope, now), null);
  assert.equal(diagnoseBridgeMessage(sceneFor(false), scope, now), null);
  assert.equal(diagnoseBridgeMessage(sceneFor(null), scope, now), null);
  assert.equal(diagnoseBridgeMessage(sceneFor(undefined), scope, now), null);
  const invalid = sceneFor(true);
  (invalid as unknown as { payload: Record<string, unknown> }).payload = {
    ...(invalid as unknown as { payload: Record<string, unknown> }).payload,
    affordances: [
      {
        ref: "sr1_AAAAAAAAAAAAAAAA",
        kind: "crop",
        name: "Crop",
        distance: 1,
        direction: "East",
        actionHint: null,
        reachable: "no",
      },
    ],
  };
  // The payload sits under `payload`, so the malformed affordance is reached and must be named by the payload
  // validator, not rejected as a malformed envelope.
  assert.equal(diagnoseBridgeMessage(invalid, scope, now), "invalid_observe_scene_result");
});
test("snapshot admits a warp's accessible as true, false, null or absent, and rejects a non-boolean", () => {
  // `accessible` is the exit's OWN survival of the engine's accessibility gate
  // (`Game1.isLocationAccessible`), the fact that lets an Agent pick a real hop instead of probing.
  // Like the scene affordance's `reachable`, it is TRI-STATE and OPTIONAL: the Mod omits a null
  // member, so ABSENT and null mean "not measured" and must never be read as false. A `hasExactKeys`
  // predicate would refuse the Mod's own payload and close the bridge with a bare `invalid_snapshot`.
  const warp = (accessible: boolean | null | undefined) => ({
    sourceX: 10,
    sourceY: 11,
    targetLocation: "FarmHouse",
    targetX: 9,
    targetY: 9,
    ...(accessible === undefined ? {} : { accessible }),
  });
  const forWarp = (entry: Record<string, unknown>) =>
    newEnvelope("snapshot", scope, { ...snapshot, warps: [entry] }, "snapshot_warp_accessible_01", now);
  // A snapshot's diagnostic sentinel for a valid payload is the literal "accepted", not null (the
  // bridge guard matches on it), so the four admissible shapes are asserted against that sentinel.
  assert.equal(diagnoseBridgeMessage(forWarp(warp(true)), scope, now), "accepted");
  assert.equal(diagnoseBridgeMessage(forWarp(warp(false)), scope, now), "accepted");
  assert.equal(diagnoseBridgeMessage(forWarp(warp(null)), scope, now), "accepted");
  assert.equal(diagnoseBridgeMessage(forWarp(warp(undefined)), scope, now), "accepted");
  // A measured non-boolean and an unknown key are both refused by the family predicate, and the
  // refusal names the offending field rather than the whole snapshot.
  for (const malformed of [
    { ...warp(true), accessible: "yes" },
    { ...warp(true), extra: true },
  ])
    assert.equal(diagnoseBridgeMessage(forWarp(malformed), scope, now), "invalid_snapshot:warps");
});

test("a warp's SOURCE may be an edge coordinate while its DESTINATION may not", () => {
  // MEASURED 2026-10-30: releasing the Mod's negative-source filter without releasing this validator closed the bridge
  // with `invalid_snapshot:warps` on the very first snapshot - the run died after 2 submissions. A Stardew map declares an
  // edge exit with the source OUTSIDE the grid (`-1 53 BusStop 42 23`, `79 -1 Mountain 15 40`), which is the native
  // engine's own encoding for "walk off this edge".
  const withSource = (sourceX: number, sourceY: number) => ({
    sourceX,
    sourceY,
    targetLocation: "BusStop",
    targetX: 42,
    targetY: 23,
  });
  const forWarp = (entry: Record<string, unknown>) =>
    newEnvelope("snapshot", scope, { ...snapshot, warps: [entry] }, "snapshot_warp_edge_01", now);

  // Town's own six edge exits: three west (`-1`, y in map) and two north (`x in map`, `-1`), plus Forest.
  for (const entry of [
    withSource(-1, 53),
    withSource(-1, 54),
    withSource(-1, 55),
    withSource(79, -1),
    withSource(80, -1),
  ])
    assert.equal(
      diagnoseBridgeMessage(forWarp(entry), scope, now),
      "accepted",
      `an edge source is legal: ${JSON.stringify(entry)}`,
    );

  // The control, and the reason this is its own predicate rather than a relaxed `isTileCoordinate`: an arrival is a real
  // map cell, so a negative destination stays refused. So does a source further outside than the one-tile boundary.
  assert.equal(
    diagnoseBridgeMessage(forWarp({ ...withSource(-1, 53), targetX: -1 }), scope, now),
    "invalid_snapshot:warps",
  );
  assert.equal(
    diagnoseBridgeMessage(forWarp({ ...withSource(-1, 53), targetY: -1 }), scope, now),
    "invalid_snapshot:warps",
  );
  assert.equal(diagnoseBridgeMessage(forWarp(withSource(-2, 53)), scope, now), "invalid_snapshot:warps");
  assert.equal(diagnoseBridgeMessage(forWarp(withSource(53, -2)), scope, now), "invalid_snapshot:warps");
});
test("observe_scene result admits water_source affordance kind and rejects unknown kinds", () => {
  const scene = newEnvelope(
    "observe_scene_result",
    scope,
    {
      observationId: "so1_WATERABCDEF01",
      currentLocation: "Farm",
      currentRegion: "Farm",
      affordances: [
        {
          ref: "sr1_water0abcdefghij",
          kind: "water_source",
          name: "Water",
          distance: 2,
          direction: "East",
          actionHint: "refill_watering_can",
        },
      ],
      summary: "1 actionable objects visible in Farm.",
      partial: false,
      truncatedReason: null,
      ground: null,
    },
    "observe_scene_water_01",
    now,
  );
  assert.equal(validateBridgeMessage(scene, scope, now), null);

  const unknownKind = newEnvelope(
    "observe_scene_result",
    scope,
    {
      observationId: "so1_WATERABCDEF01",
      currentLocation: "Farm",
      currentRegion: "Farm",
      affordances: [
        {
          ref: "sr1_water0abcdefghij",
          kind: "geyser",
          name: "Water",
          distance: 2,
          direction: "East",
          actionHint: null,
        },
      ],
      summary: "1 actionable objects visible in Farm.",
      partial: false,
      truncatedReason: null,
      ground: null,
    },
    "observe_scene_water_02",
    now,
  );
  assert.equal(diagnoseBridgeMessage(unknownKind, scope, now), "invalid_observe_scene_result");
});

test("observe_scene ground summary accepts real shapes and rejects impossible counts", () => {
  // Ground is a separate axis from affordances: it says what the tile IS (read
  // from the map's Back-layer `Type`), not what can be done there. The counts
  // must stay self-consistent so the Agent can trust `dominantTileCount`, and
  // the deviation list is bounded so one noisy region cannot inflate the payload.
  const sceneWithGround = (ground: unknown) =>
    newEnvelope(
      "observe_scene_result",
      scope,
      {
        observationId: "so1_GROUNDABCDEF01",
        currentLocation: "Farm",
        currentRegion: "Farm",
        affordances: [],
        summary: "Nothing actionable is visible in Farm.",
        partial: false,
        truncatedReason: null,
        ground,
      },
      "observe_scene_ground_01",
      now,
    );

  const uniform = {
    dominantKind: "grass",
    dominantTileCount: 49,
    scannedTileCount: 49,
    exceptions: [],
    omittedExceptionTileCount: 0,
  };
  assert.equal(diagnoseBridgeMessage(sceneWithGround(uniform), scope, now), null);

  const mixed = {
    dominantKind: "grass",
    dominantTileCount: 46,
    scannedTileCount: 49,
    exceptions: [
      { tileX: 2, tileY: 2, kind: "dirt" },
      { tileX: 3, tileY: 2, kind: "wood" },
    ],
    omittedExceptionTileCount: 1,
  };
  assert.equal(diagnoseBridgeMessage(sceneWithGround(mixed), scope, now), null);

  // Absent ground is a real state: the Mod may not have scanned tiles.
  assert.equal(diagnoseBridgeMessage(sceneWithGround(null), scope, now), null);

  // Dominant cannot exceed what was scanned.
  assert.equal(
    diagnoseBridgeMessage(sceneWithGround({ ...uniform, dominantTileCount: 50, scannedTileCount: 49 }), scope, now),
    "invalid_observe_scene_result",
  );
  // An unnamed surface must still use the engine's own fallback value, not a new label.
  assert.equal(
    diagnoseBridgeMessage(sceneWithGround({ ...uniform, dominantKind: "sand" }), scope, now),
    "invalid_observe_scene_result",
  );
  assert.equal(
    diagnoseBridgeMessage(
      sceneWithGround({ ...uniform, exceptions: [{ tileX: 1, tileY: 1, kind: "sand" }] }),
      scope,
      now,
    ),
    "invalid_observe_scene_result",
  );
  // The deviation list is bounded.
  assert.equal(
    diagnoseBridgeMessage(
      sceneWithGround({
        ...uniform,
        exceptions: Array.from({ length: 13 }, (_, index) => ({ tileX: index, tileY: 0, kind: "stone" })),
      }),
      scope,
      now,
    ),
    "invalid_observe_scene_result",
  );
  // Unknown extra keys on the summary or on a tile fail closed.
  assert.equal(
    diagnoseBridgeMessage(sceneWithGround({ ...uniform, extra: 1 }), scope, now),
    "invalid_observe_scene_result",
  );
  assert.equal(
    diagnoseBridgeMessage(
      sceneWithGround({
        ...uniform,
        dominantTileCount: 48,
        scannedTileCount: 49,
        exceptions: [{ tileX: 1, tileY: 1, kind: "stone", extra: 1 }],
      }),
      scope,
      now,
    ),
    "invalid_observe_scene_result",
  );
});

test("observe_scene ground_limit is an admitted truncation reason", () => {
  const envelope = newEnvelope(
    "observe_scene_result",
    scope,
    {
      observationId: "so1_GROUNDLIMIT01",
      currentLocation: "Farm",
      currentRegion: "Farm",
      affordances: [],
      summary: "Nothing actionable is visible in Farm.",
      partial: true,
      truncatedReason: "ground_limit",
      ground: {
        dominantKind: "grass",
        dominantTileCount: 1,
        scannedTileCount: 41,
        exceptions: [],
        omittedExceptionTileCount: 40,
      },
    },
    "observe_scene_ground_02",
    now,
  );
  assert.equal(diagnoseBridgeMessage(envelope, scope, now), null);

  const bakedIn = { ...envelope, payload: { ...envelope.payload, truncatedReason: "made_up" } };
  assert.equal(diagnoseBridgeMessage(bakedIn, scope, now), "invalid_observe_scene_result");
});

test("snapshot admits villagerWhereabouts and rejects malformed rows", () => {
  // The per-location target arrays only describe the current map, so this field
  // is the only fact that tells the Agent a villager is on another map instead
  // of making it search map by map.
  const base = {
    revision: 5,
    location: "Farm",
    discoveryRadius: 6,
    tile: { x: 10, y: 11 },
    stamina: 270,
    exhausted: false,
    health: 100,
    actionable: true,
    capabilities: [],
    catalogRevision: 1,
    enabledActionIds: [],
    presentationLocale: "en-US",
    timeOfDay: 600,
    dayOfMonth: 1,
    seasonIndex: 0,
    year: 1,
    activeExecution: null,
  };
  const row = {
    targetId: "npc_relationship_jodi",
    npcName: "Jodi",
    displayName: "Jodi",
    location: "SeedShop",
    x: 3,
    y: 8,
    inCurrentLocation: false,
  };
  assert.equal(
    diagnoseBridgeMessage(
      newEnvelope("snapshot", scope, { ...base, villagerWhereabouts: [row] }, "vw_ok", now),
      scope,
      now,
    ),
    "accepted",
  );
  assert.equal(
    diagnoseBridgeMessage(
      newEnvelope("snapshot", scope, { ...base, villagerWhereabouts: [] }, "vw_empty", now),
      scope,
      now,
    ),
    "accepted",
  );
  // An unknown extra key must fail closed rather than be silently forwarded.
  assert.equal(
    diagnoseBridgeMessage(
      newEnvelope("snapshot", scope, { ...base, villagerWhereabouts: [{ ...row, extra: 1 }] }, "vw_extra", now),
      scope,
      now,
    ),
    "invalid_snapshot:villagerWhereabouts",
  );
  // The readable name is required; an empty one is not a valid fact.
  assert.equal(
    diagnoseBridgeMessage(
      newEnvelope("snapshot", scope, { ...base, villagerWhereabouts: [{ ...row, displayName: "" }] }, "vw_noname", now),
      scope,
      now,
    ),
    "invalid_snapshot:villagerWhereabouts",
  );
  assert.equal(
    diagnoseBridgeMessage(
      newEnvelope(
        "snapshot",
        scope,
        { ...base, villagerWhereabouts: [{ ...row, inCurrentLocation: "yes" }] },
        "vw_bool",
        now,
      ),
      scope,
      now,
    ),
    "invalid_snapshot:villagerWhereabouts",
  );
  // Bound is 64 entries.
  assert.equal(
    diagnoseBridgeMessage(
      newEnvelope(
        "snapshot",
        scope,
        { ...base, villagerWhereabouts: Array.from({ length: 65 }, () => row) },
        "vw_many",
        now,
      ),
      scope,
      now,
    ),
    "invalid_snapshot:villagerWhereabouts",
  );
});

test("snapshot admits weather and harvestWhereabouts and rejects malformed values", () => {
  const base = {
    revision: 5,
    location: "Farm",
    discoveryRadius: 6,
    tile: { x: 10, y: 11 },
    stamina: 270,
    exhausted: false,
    health: 100,
    actionable: true,
    capabilities: [],
    catalogRevision: 1,
    enabledActionIds: [],
    presentationLocale: "en-US",
    timeOfDay: 600,
    dayOfMonth: 1,
    seasonIndex: 0,
    year: 1,
    activeExecution: null,
  };
  // weather is optional for wire compatibility with older Mod snapshots, but
  // when present it must be one of the projected tokens - free text would let
  // a malformed Mod smuggle arbitrary string into the snapshot.
  for (const token of ["sunny", "rain", "snow", "lightning", "debris", "unknown"]) {
    assert.equal(
      diagnoseBridgeMessage(newEnvelope("snapshot", scope, { ...base, weather: token }, `w_${token}`, now), scope, now),
      "accepted",
    );
  }
  assert.equal(
    diagnoseBridgeMessage(newEnvelope("snapshot", scope, { ...base, weather: "frosty" }, "w_free", now), scope, now),
    "invalid_snapshot:weather",
  );
  assert.equal(
    diagnoseBridgeMessage(newEnvelope("snapshot", scope, { ...base, weather: 42 }, "w_num", now), scope, now),
    "invalid_snapshot:weather",
  );

  // harvestWhereabouts follows the villagerWhereabouts shape: exact keys,
  // bounded count, real tiles, 64-entry cap.
  const row = { location: "Farm", readyForHarvestCount: 1, nearestX: 64, nearestY: 18 };
  assert.equal(
    diagnoseBridgeMessage(
      newEnvelope("snapshot", scope, { ...base, harvestWhereabouts: [row] }, "hw_ok", now),
      scope,
      now,
    ),
    "accepted",
  );
  assert.equal(
    diagnoseBridgeMessage(
      newEnvelope("snapshot", scope, { ...base, harvestWhereabouts: [] }, "hw_empty", now),
      scope,
      now,
    ),
    "accepted",
  );
  assert.equal(
    diagnoseBridgeMessage(
      newEnvelope("snapshot", scope, { ...base, harvestWhereabouts: [{ ...row, extra: 1 }] }, "hw_extra", now),
      scope,
      now,
    ),
    "invalid_snapshot:harvestWhereabouts",
  );
  assert.equal(
    diagnoseBridgeMessage(
      newEnvelope(
        "snapshot",
        scope,
        { ...base, harvestWhereabouts: [{ ...row, readyForHarvestCount: -1 }] },
        "hw_neg",
        now,
      ),
      scope,
      now,
    ),
    "invalid_snapshot:harvestWhereabouts",
  );
  assert.equal(
    diagnoseBridgeMessage(
      newEnvelope(
        "snapshot",
        scope,
        { ...base, harvestWhereabouts: [{ ...row, nearestX: -3, nearestY: 99999 }] },
        "hw_tile",
        now,
      ),
      scope,
      now,
    ),
    "invalid_snapshot:harvestWhereabouts",
  );
  assert.equal(
    diagnoseBridgeMessage(
      newEnvelope(
        "snapshot",
        scope,
        { ...base, harvestWhereabouts: Array.from({ length: 65 }, () => row) },
        "hw_many",
        now,
      ),
      scope,
      now,
    ),
    "invalid_snapshot:harvestWhereabouts",
  );
});

test("a whereabouts row carries BOTH tile coordinates or NEITHER, and never one of them", () => {
  // The count is a fact every loaded map has; the nearest tile is a fact only the map the actor stands on has, so an
  // off-map row publishes its count alone (the Mod omits the pair). Half an address - one axis of a tile - names no place
  // at all, and admitting it would let a reader draw a coordinate out of `x` and a stale one out of `y`.
  const base = {
    revision: 5,
    location: "FarmHouse",
    discoveryRadius: 6,
    tile: { x: 10, y: 11 },
    stamina: 270,
    exhausted: false,
    health: 100,
    actionable: true,
    capabilities: [],
    catalogRevision: 1,
    enabledActionIds: [],
    presentationLocale: "en-US",
    timeOfDay: 600,
    dayOfMonth: 1,
    seasonIndex: 0,
    year: 1,
    activeExecution: null,
  };
  const diagnose = (payload: Record<string, unknown>, id: string): string | null =>
    diagnoseBridgeMessage(newEnvelope("snapshot", scope, { ...base, ...payload }, id, now), scope, now);

  const families = [
    {
      field: "harvestWhereabouts",
      count: { readyForHarvestCount: 3 },
    },
    {
      field: "wateringWhereabouts",
      count: { needsWaterCount: 12 },
    },
  ];
  for (const family of families) {
    assert.equal(
      diagnose({ [family.field]: [{ location: "Farm", ...family.count }] }, `${family.field}_offmap`),
      "accepted",
    );
    assert.equal(
      diagnose(
        { [family.field]: [{ location: "Farm", ...family.count, nearestX: 4, nearestY: 9 }] },
        `${family.field}_here`,
      ),
      "accepted",
    );
    for (const half of [{ nearestX: 4 }, { nearestY: 9 }])
      assert.equal(
        diagnose({ [family.field]: [{ location: "Farm", ...family.count, ...half }] }, `${family.field}_half`),
        `invalid_snapshot:${family.field}`,
        `${family.field} admitted half a tile: ${JSON.stringify(half)}`,
      );
  }
});

test("a snapshot taken while an execution is in flight carries the body owner, its PHASE, and the cancel safety that follows from it", () => {
  // This is the coverage whose ABSENCE let a real defect through: the Mod gained `ownerKind`/`interruptible`
  // on the wire active execution while this side still required exactly six keys, so every snapshot taken
  // during an in-flight action would have been refused as `invalid_snapshot` and the bridge would have closed
  // the transport. No committed fixture ever sent a non-null activeExecution, so nothing could see it.
  const inFlight = {
    ...snapshot,
    actionable: false,
    activeExecution: {
      executionId: "execution_01",
      requestId: "request_01",
      action: "move_to_tile",
      state: "accepted",
      reasonCode: "accepted",
      evidence: null,
      ownerKind: "body_owned_by_movement",
      interruptible: true,
    },
  };
  assert.equal(validateBridgeMessage(newEnvelope("snapshot", scope, inFlight, "inflight_1", now), scope, now), null);

  // A Mod that predates the two members must still validate: they are optional, not required.
  const older = {
    ...inFlight,
    activeExecution: {
      executionId: "execution_01",
      requestId: "request_01",
      action: "move_to_tile",
      state: "accepted",
      reasonCode: "accepted",
      evidence: null,
    },
  };
  assert.equal(validateBridgeMessage(newEnvelope("snapshot", scope, older, "older_1", now), scope, now), null);

  // The phase pair, added for the same reason as the owner pair above: a hold's cancel safety is a property of
  // its PHASE, and the Host must be able to see both while refusing nothing it should accept.
  const withPhase = {
    ...inFlight,
    activeExecution: { ...inFlight.activeExecution, phase: "approaching", cancelSafe: true },
  };
  assert.equal(validateBridgeMessage(newEnvelope("snapshot", scope, withPhase, "phase_1", now), scope, now), null);

  // Absent is fine (an older Mod), and a wrong type is not.
  assert.equal(
    diagnoseBridgeMessage(
      newEnvelope(
        "snapshot",
        scope,
        { ...inFlight, activeExecution: { ...inFlight.activeExecution, cancelSafe: "yes" } },
        "bad_cancel_safe",
        now,
      ),
      scope,
      now,
    ),
    "invalid_snapshot:activeExecution:cancelSafe",
  );

  // A WRONG TYPE is still refused, so the allowance did not become a hole.
  // validateBridgeMessage returns the BARE code for a snapshot; the named code comes from the diagnostic
  // (this is the pair the neighbouring tests use). Assert the name, because the name is the diagnosis.
  assert.equal(
    diagnoseBridgeMessage(
      newEnvelope(
        "snapshot",
        scope,
        { ...inFlight, activeExecution: { ...inFlight.activeExecution, interruptible: "yes" } },
        "bad_type",
        now,
      ),
      scope,
      now,
    ),
    "invalid_snapshot:activeExecution:interruptible",
  );
  // And an unknown key is still an unknown key.
  assert.equal(
    diagnoseBridgeMessage(
      newEnvelope(
        "snapshot",
        scope,
        { ...inFlight, activeExecution: { ...inFlight.activeExecution, whatever: 1 } },
        "bad_key",
        now,
      ),
      scope,
      now,
    ),
    "invalid_snapshot:activeExecution:unexpected_key",
  );
});
test("snapshot admits crafting/cooking recipe and cooking-station discovery and rejects malformed rows", () => {
  // craft_item and cook_recipe accept only expectedTargetId, so without these
  // lists an Agent had no way to learn a recipe key - and cook_recipe had no way
  // to learn where any cooking station is at all.
  const base = {
    revision: 5,
    location: "FarmHouse",
    discoveryRadius: 6,
    tile: { x: 4, y: 5 },
    stamina: 270,
    exhausted: false,
    health: 100,
    actionable: true,
    capabilities: [],
    catalogRevision: 1,
    enabledActionIds: [],
    presentationLocale: "en-US",
    timeOfDay: 600,
    dayOfMonth: 1,
    seasonIndex: 0,
    year: 1,
    activeExecution: null,
  };
  const recipe = {
    targetId: "Wood_Fence",
    displayName: "Wood Fence",
    ingredientsAvailable: true,
    missingIngredients: [],
  };
  const station = {
    targetId: "cooking_station_0123456789abcdef",
    location: "FarmHouse",
    x: 4,
    y: 5,
    stationKind: "kitchen",
  };
  assert.equal(
    diagnoseBridgeMessage(
      newEnvelope(
        "snapshot",
        scope,
        {
          ...base,
          craftingRecipeTargets: [recipe],
          cookingRecipeTargets: [{ ...recipe, targetId: "Fried_Egg" }],
          cookingStationTargets: [station],
        },
        "recipe_ok",
        now,
      ),
      scope,
      now,
    ),
    "accepted",
  );
  assert.equal(
    diagnoseBridgeMessage(
      newEnvelope(
        "snapshot",
        scope,
        { ...base, craftingRecipeTargets: [], cookingRecipeTargets: [], cookingStationTargets: [] },
        "recipe_empty",
        now,
      ),
      scope,
      now,
    ),
    "accepted",
  );
  // The cookout kit is a first-class station kind, so it must round trip too.
  assert.equal(
    diagnoseBridgeMessage(
      newEnvelope(
        "snapshot",
        scope,
        { ...base, cookingStationTargets: [{ ...station, stationKind: "cookout_kit" }] },
        "recipe_kit",
        now,
      ),
      scope,
      now,
    ),
    "accepted",
  );
  // The row states ONE fact twice - the boolean the action's gate decides on and the ingredients it is short of - so
  // a row whose halves disagree is refused with both readings rather than with the family name. That is the check that
  // keeps the boolean from being a second, independent claim beside an array a plan is priced from.
  for (const [field, bad, reading] of [
    [
      "craftingRecipeTargets",
      { ...recipe, ingredientsAvailable: false },
      "recipe_row_two_spellings:ingredientsAvailable=false:missingIngredients=0",
    ],
    [
      "cookingRecipeTargets",
      {
        ...recipe,
        targetId: "Fried_Egg",
        ingredientsAvailable: true,
        missingIngredients: [{ qualifiedItemId: "-5", displayName: "Egg", needed: 1, held: 0 }],
      },
      "recipe_row_two_spellings:ingredientsAvailable=true:missingIngredients=1",
    ],
  ] as const) {
    assert.equal(
      diagnoseBridgeMessage(
        newEnvelope("snapshot", scope, { ...base, [field]: [bad] }, `recipe_spellings_${field}`, now),
        scope,
        now,
      ),
      reading,
      `${field}: a row whose two spellings of availability disagree must name both numbers`,
    );
  }
  // A recipe that IS short is accepted with its reasons on it, whatever kind of ingredient key is short: an item key
  // published qualified, or a category key the engine spells as its own negative number.
  assert.equal(
    diagnoseBridgeMessage(
      newEnvelope(
        "snapshot",
        scope,
        {
          ...base,
          craftingRecipeTargets: [
            {
              ...recipe,
              targetId: "Furnace",
              ingredientsAvailable: false,
              missingIngredients: [{ qualifiedItemId: "(O)378", displayName: "Copper Ore", needed: 20, held: 3 }],
            },
          ],
          cookingRecipeTargets: [
            {
              ...recipe,
              targetId: "Fried_Egg",
              ingredientsAvailable: false,
              missingIngredients: [{ qualifiedItemId: "-5", displayName: "Egg", needed: 2, held: 0 }],
            },
          ],
        },
        "recipe_reasons",
        now,
      ),
      scope,
      now,
    ),
    "accepted",
  );
  for (const [field, bad] of [
    ["craftingRecipeTargets", { ...recipe, extra: 1 }],
    ["craftingRecipeTargets", { ...recipe, ingredientsAvailable: "yes" }],
    ["cookingRecipeTargets", { ...recipe, displayName: "" }],
    ["cookingRecipeTargets", { ...recipe, missingIngredients: undefined }],
    [
      "craftingRecipeTargets",
      {
        ...recipe,
        ingredientsAvailable: false,
        missingIngredients: [{ qualifiedItemId: "(O)378", displayName: "Copper Ore", needed: 3, held: 3 }],
      },
    ],
    [
      "cookingRecipeTargets",
      { targetId: "Wood Fence", displayName: "Wood Fence", ingredientsAvailable: true, missingIngredients: [] },
    ],
  ] as const) {
    assert.match(
      String(
        diagnoseBridgeMessage(
          newEnvelope("snapshot", scope, { ...base, [field]: [bad] }, `recipe_bad_${field}`, now),
          scope,
          now,
        ),
      ),
      new RegExp(`^invalid_snapshot:${field}`, "u"),
      field,
    );
  }
  for (const bad of [
    { ...station, extra: 1 },
    { ...station, stationKind: "stove" },
    { ...station, targetId: "cooking_station_zzzz" },
    { ...station, x: -1 },
  ]) {
    assert.equal(
      diagnoseBridgeMessage(
        newEnvelope("snapshot", scope, { ...base, cookingStationTargets: [bad] }, "station_bad", now),
        scope,
        now,
      ),
      "invalid_snapshot:cookingStationTargets",
    );
  }
  // Both recipe lists are bounded at 64, stations at 16.
  assert.match(
    String(
      diagnoseBridgeMessage(
        newEnvelope(
          "snapshot",
          scope,
          { ...base, craftingRecipeTargets: Array.from({ length: 65 }, () => recipe) },
          "recipe_many",
          now,
        ),
        scope,
        now,
      ),
    ),
    /^invalid_snapshot:craftingRecipeTargets:count=65$/u,
  );
  assert.equal(
    diagnoseBridgeMessage(
      newEnvelope(
        "snapshot",
        scope,
        { ...base, cookingStationTargets: Array.from({ length: 17 }, () => station) },
        "station_many",
        now,
      ),
      scope,
      now,
    ),
    "invalid_snapshot:cookingStationTargets",
  );
  // Minecart objectives: one entry per (station tile, destination). The target
  // ID pattern, every bounded fact, and the 24-entry bound all fail closed.
  const ride = {
    targetId: "minecart_0123456789abcdef",
    networkId: "Default",
    destinationId: "BusStop",
    displayName: "Bus Stop",
    price: 0,
    stationX: 10,
    stationY: 10,
    targetLocation: "BusStop",
    targetTileX: 20,
    targetTileY: 12,
  };
  assert.equal(
    diagnoseBridgeMessage(
      newEnvelope("snapshot", scope, { ...base, minecartTargets: [ride] }, "ride_ok", now),
      scope,
      now,
    ),
    "accepted",
  );
  assert.equal(
    diagnoseBridgeMessage(
      newEnvelope("snapshot", scope, { ...base, minecartTargets: [{ ...ride, price: 100 }] }, "ride_price", now),
      scope,
      now,
    ),
    "accepted",
  );
  for (const bad of [
    { ...ride, extra: 1 },
    { ...ride, targetId: "minecart_zzzz" },
    { ...ride, targetId: "chest_0123456789abcdef" },
    { ...ride, price: -1 },
    { ...ride, price: 1.5 },
    { ...ride, networkId: "" },
    { ...ride, targetLocation: "" },
    { ...ride, stationX: -1 },
  ]) {
    assert.equal(
      diagnoseBridgeMessage(
        newEnvelope("snapshot", scope, { ...base, minecartTargets: [bad] }, "ride_bad", now),
        scope,
        now,
      ),
      "invalid_snapshot:minecartTargets",
    );
  }
  assert.equal(
    diagnoseBridgeMessage(
      newEnvelope(
        "snapshot",
        scope,
        { ...base, minecartTargets: Array.from({ length: 25 }, () => ride) },
        "ride_many",
        now,
      ),
      scope,
      now,
    ),
    "invalid_snapshot:minecartTargets",
  );
});

/**
 * A machine target row publishes what its own `Data/Machines` rows declare it takes, and its three states are distinct: a
 * bounded list, an EMPTY list (the machine data was read and declares no load input) and an explicit `null` (the data
 * could not answer). Collapsing any two of those is the defect the field exists to prevent - a furnace published as a
 * loadable target with no statement of inputs is how coffee beans were aimed at one (measured 2026-10-31).
 *
 * The cap is not restated here: it is read out of the language-neutral wire schema, so this test fails when the schema
 * and the Host validator drift apart instead of pinning today's number twice.
 */
test("a machine row's published acceptance is bounded by the wire schema and keeps unknown apart from nothing", async () => {
  const schema = JSON.parse(
    await readFile(new URL("../../protocol/bridge-v1.schema.json", import.meta.url), "utf8"),
  ) as { $defs: { machineAcceptance: { properties: { inputs: { maxItems: number } } } } };
  const maxItems = schema.$defs.machineAcceptance.properties.inputs.maxItems;
  assert.ok(maxItems > 0, "the schema must cap the acceptance list, or an unbounded frame is admissible");

  const row = {
    targetId: "machine_0123456789abcdef",
    x: 5,
    y: 6,
    qualifiedItemId: "(BC)13",
    displayName: "Furnace",
    readyForHarvest: false,
    minutesUntilReady: 0,
    accepts: { inputs: ["(O)378 x5", "(O)380 x5"], omitted: 0 },
  };

  assert.equal(isMachineTargetFact(row), true, "the furnace row states its own inputs");
  assert.equal(isMachineTargetFact({ ...row, accepts: null }), true, "unknown is a published fact");
  assert.equal(
    isMachineTargetFact({ ...row, accepts: { inputs: [], omitted: 0 } }),
    true,
    "a machine that declares no load input publishes an empty list, which is not the same fact as null",
  );
  assert.equal(
    isMachineTargetFact({
      ...row,
      accepts: { inputs: Array.from({ length: maxItems }, () => "(O)378 x5"), omitted: 3 },
    }),
    true,
    "the schema's cap is the validator's cap",
  );

  for (const bad of [
    { ...row, accepts: { inputs: Array.from({ length: maxItems + 1 }, () => "(O)378 x5"), omitted: 0 } },
    { ...row, accepts: { inputs: [""], omitted: 0 } },
    { ...row, accepts: { inputs: [], omitted: -1 } },
    { ...row, accepts: { inputs: [], omitted: 0, extra: 1 } },
  ])
    assert.equal(isMachineTargetFact(bad), false, `refused: ${JSON.stringify(bad.accepts).slice(0, 80)}`);
});

/**
 * The action-policy frame's payload is the two denial keys and nothing else.
 *
 * The population that matters is "the keys the Mod's `config.json` binds", and the frame deliberately carries the half a
 * RUNNING Mod honours. An extra key is refused rather than ignored: the document already owns the credential, fixture and
 * test-only fields, and a frame that could carry them would be a second config authority over a running world.
 */
test("the action-policy frame admits exactly the two denial keys, in the casing the bridge codec uses", () => {
  const envelope = (payload: unknown) =>
    newEnvelope("farmhand_action_policy_request", scope, payload as never, "policy_01", now);

  assert.equal(validateBridgeMessage(envelope({ deniedActions: [], deniedActionFamilies: [] }), scope, now), null);
  assert.equal(
    validateBridgeMessage(envelope({ deniedActions: ["water_crop"], deniedActionFamilies: ["crops"] }), scope, now),
    null,
  );

  for (const refused of [
    { deniedActions: [] },
    { deniedActions: [], deniedActionFamilies: [], experimentalActions: ["x"] },
    { DeniedActions: [], DeniedActionFamilies: [] },
    { deniedActions: [""], deniedActionFamilies: [] },
    { deniedActions: ["not an id"], deniedActionFamilies: [] },
    { deniedActions: [], deniedActionFamilies: "crops" },
  ])
    assert.equal(
      validateBridgeMessage(envelope(refused), scope, now),
      "invalid_farmhand_action_policy_request",
      `refused: ${JSON.stringify(refused)}`,
    );
});
