import assert from "node:assert/strict";
import test from "node:test";

import { TERMINAL_EXECUTION_STATES } from "../terminal-execution-states.generated.js";
import {
  validateAdapterCatalogPublish,
  validateAdapterData,
  validateAdapterDeclaration,
  validateAdapterObservationKinds,
} from "./adapter-schema.js";
import { GAME_ADAPTER_FIELD_LEDGER } from "./field-ledger.js";
import {
  GAME_ADAPTER_CAPABILITIES,
  GAME_ADAPTER_MAX_FRAME_BYTES,
  GAME_ADAPTER_MESSAGE_DIRECTIONS,
  GAME_ADAPTER_PROTOCOL,
  GAME_ADAPTER_PROTOCOL_VERSION,
  GameAdapterSchemas,
  GameAdapterValidators,
  validateGameAdapterMessage,
} from "./contract.js";

const hello = Object.freeze({
  protocol: GAME_ADAPTER_PROTOCOL,
  type: "hello",
  requestId: "req_hello_1",
  payload: {
    adapterId: "probe_adapter",
    adapterVersion: "0.1.0",
    protocolVersion: GAME_ADAPTER_PROTOCOL_VERSION,
    capabilities: { session: 1, action: 1, observation: 1, speech: 1 },
    observationKinds: [],
  },
});

const claim = Object.freeze({
  protocol: GAME_ADAPTER_PROTOCOL,
  type: "session.claim",
  requestId: "req_claim_1",
  payload: {
    integrationId: "probe_adapter",
    saveId: "save-1",
    worldId: "world-1",
    playerId: "player-1",
    gameVersion: "1.0.0",
    modVersion: "0.1.0",
  },
});

const actionExecute = Object.freeze({
  protocol: GAME_ADAPTER_PROTOCOL,
  type: "action.execute",
  requestId: "req_exec_1",
  sessionId: "ses_probe",
  payload: {
    actionId: "probe_move",
    actionVersion: 1,
    catalogRevision: 1,
    arguments: { to: "farm" },
    actionIdempotencyKey: "act_dag-ok_a",
    programContext: { programId: "dag-ok", nodeId: "a" },
    deadlineMs: 2000,
    stopEpoch: 0,
  },
});

const actionReceipt = Object.freeze({
  protocol: GAME_ADAPTER_PROTOCOL,
  type: "action.receipt",
  requestId: "evt_1",
  replyTo: "req_exec_1",
  payload: {
    actionId: "probe_move",
    actionVersion: 1,
    catalogRevision: 1,
    actionIdempotencyKey: "act_dag-ok_a",
    programContext: { programId: "dag-ok", nodeId: "a" },
    status: "succeeded",
    result: { to: "farm" },
    evidence: { nativeEvent: "probe_probe_move" },
    postcondition: { satisfied: true },
    worldRevision: 11,
  },
});

const actionInputSchema = Object.freeze({
  type: "object",
  additionalProperties: false,
  required: ["target"],
  properties: {
    target: { type: "string", minLength: 1, maxLength: 64, resolvedAtExecution: true },
  },
});

const actionDescriptor = Object.freeze({
  id: "probe_resolve",
  version: 1,
  title: "Resolve target at execution",
  description: "Probe action with resolvedAtExecution parameter",
  inputSchema: actionInputSchema,
  resultSchema: {
    type: "object",
    additionalProperties: false,
    properties: { target: { type: "string", maxLength: 64 } },
  },
  policyTags: ["world_mutation"],
});

test("core message schemas accept the closed happy-path frames", () => {
  for (const message of [hello, claim, actionExecute, actionReceipt]) {
    const result = validateGameAdapterMessage(message);
    assert.equal(result.ok, true, `${String(message.type)}: ${JSON.stringify(result)}`);
    assert.equal(result.ok && result.type, message.type);
  }
});

test("action.execute and action.receipt require a positive catalogRevision binding", () => {
  const withoutCatalogRevision = (payload: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(Object.entries(payload).filter(([key]) => key !== "catalogRevision"));
  const frames = [
    [GameAdapterValidators.ActionExecute, actionExecute],
    [GameAdapterValidators.ActionReceipt, actionReceipt],
  ] as const;
  for (const [validator, frame] of frames) {
    const payload = frame.payload as unknown as Record<string, unknown>;
    assert.equal(validator.Check(frame), true, `${frame.type} accepts catalogRevision`);
    assert.equal(
      validator.Check({ ...frame, payload: withoutCatalogRevision(payload) }),
      false,
      `${frame.type} requires catalogRevision`,
    );
    assert.equal(
      validateGameAdapterMessage({ ...frame, payload: withoutCatalogRevision(payload) }).ok,
      false,
      `${frame.type} without catalogRevision fails the closed union`,
    );
    for (const invalid of [0, -1, 1.5, "1"]) {
      assert.equal(
        validator.Check({ ...frame, payload: { ...payload, catalogRevision: invalid } }),
        false,
        `${frame.type} rejects catalogRevision ${JSON.stringify(invalid)}`,
      );
    }
  }
});

test("core message schemas reject extra fields, wrong protocol and missing bound fields", () => {
  assert.equal(validateGameAdapterMessage({ ...hello, extra: true }).ok, false);
  assert.equal(validateGameAdapterMessage({ ...hello, protocol: "gamebuddy.adapter/v2" }).ok, false);
  assert.equal(
    validateGameAdapterMessage({ ...hello, payload: { ...hello.payload, observationKinds: undefined } }).ok,
    false,
  );
  assert.equal(validateGameAdapterMessage({ ...actionExecute, sessionId: undefined }).ok, false);
  assert.equal(
    validateGameAdapterMessage({ ...actionReceipt, payload: { ...actionReceipt.payload, extra: 1 } }).ok,
    false,
  );
  assert.equal(
    validateGameAdapterMessage({ ...claim, payload: { ...claim.payload, continuityId: "not-an-adapter-field" } }).ok,
    false,
  );
});

test("action and stop receipts accept exactly the generated terminal state vocabulary", () => {
  for (const status of TERMINAL_EXECUTION_STATES) {
    const receipt = { ...actionReceipt, payload: { ...actionReceipt.payload, status } };
    assert.equal(GameAdapterValidators.ActionReceipt.Check(receipt), true, status);
  }
  assert.equal(
    GameAdapterValidators.ActionReceipt.Check({
      ...actionReceipt,
      payload: { ...actionReceipt.payload, status: "done" },
    }),
    false,
  );
  assert.equal(
    GameAdapterValidators.ActionReceipt.Check({
      ...actionReceipt,
      payload: { ...actionReceipt.payload, status: "cancelled" },
    }),
    true,
  );
  const stopSettled = {
    protocol: GAME_ADAPTER_PROTOCOL,
    type: "stop.settled",
    requestId: "evt_stop",
    replyTo: "req_stop",
    payload: { stopEpoch: 7, status: "cancelled" },
  };
  assert.equal(GameAdapterValidators.StopSettled.Check(stopSettled), true);
  assert.equal(
    GameAdapterValidators.StopSettled.Check({ ...stopSettled, payload: { stopEpoch: 7, status: "done" } }),
    false,
  );
});

const observationEvent = Object.freeze({
  protocol: GAME_ADAPTER_PROTOCOL,
  type: "observation",
  requestId: "evt_observation_1",
  sessionId: "ses_probe",
  seq: 42,
  payload: {
    kind: "probe_cells",
    worldRevision: 11,
    observedAt: "2026-12-20T00:00:00Z",
    data: { cells: ["a1", "a2"] },
    rendered: "world event: a1,a2",
  },
});

test("adapter-initiated observation events carry session, sequence, revision and bounded rendered text", () => {
  const result = validateGameAdapterMessage(observationEvent);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.ok && result.type, "observation");
  assert.equal(GameAdapterValidators.Observation.Check(observationEvent), true);
  assert.equal(validateGameAdapterMessage({ ...observationEvent, sessionId: undefined }).ok, false);
  assert.equal(validateGameAdapterMessage({ ...observationEvent, seq: 0 }).ok, false);
  assert.equal(
    validateGameAdapterMessage({ ...observationEvent, payload: { ...observationEvent.payload, extra: true } }).ok,
    false,
  );
  assert.equal(
    validateGameAdapterMessage({
      ...observationEvent,
      payload: { ...observationEvent.payload, observedAt: "yesterday" },
    }).ok,
    false,
  );
});

test("observation query/result and speech delivery keep protocol-only envelopes", () => {
  const query = {
    protocol: GAME_ADAPTER_PROTOCOL,
    type: "observation.query",
    requestId: "req_q1",
    sessionId: "ses_probe",
    payload: { queryId: "q1", kind: "probe_cells", parameters: { limit: 2 }, minWorldRevision: 10 },
  };
  assert.equal(GameAdapterValidators.ObservationQuery.Check(query), true);
  assert.equal(
    GameAdapterValidators.ObservationQuery.Check({ ...query, payload: { ...query.payload, extra: true } }),
    false,
  );
  const result = {
    protocol: GAME_ADAPTER_PROTOCOL,
    type: "observation.result",
    requestId: "evt_q1",
    replyTo: "req_q1",
    payload: {
      queryId: "q1",
      kind: "probe_cells",
      worldRevision: 10,
      observedAt: "2026-12-20T00:00:00Z",
      data: { cells: ["a1", "a2"] },
      rendered: "world observation: a1,a2",
      nextCursor: "page-2",
      hasMore: true,
    },
  };
  assert.equal(GameAdapterValidators.ObservationResult.Check(result), true);
  assert.equal(
    GameAdapterValidators.ObservationResult.Check({
      ...result,
      payload: { ...result.payload, observedAt: "yesterday" },
    }),
    false,
  );
  const speech = {
    protocol: GAME_ADAPTER_PROTOCOL,
    type: "speech.deliver",
    requestId: "req_speech",
    sessionId: "ses_probe",
    payload: { deliveryId: "d1", text: "hello" },
  };
  assert.equal(GameAdapterValidators.SpeechDeliver.Check(speech), true);
  assert.equal(
    GameAdapterValidators.SpeechDeliver.Check({ ...speech, payload: { ...speech.payload, extra: "x" } }),
    false,
  );
  const delivered = {
    protocol: GAME_ADAPTER_PROTOCOL,
    type: "speech.delivered",
    requestId: "evt_speech",
    replyTo: "req_speech",
    payload: { deliveryId: "d1", status: "truncated", deliveredChars: 12 },
  };
  assert.equal(GameAdapterValidators.SpeechDelivered.Check(delivered), true);
  assert.equal(
    GameAdapterValidators.SpeechDelivered.Check({ ...delivered, payload: { ...delivered.payload, status: "partial" } }),
    false,
  );
});

test("adapter declarations enforce the supported closed schema subset", () => {
  assert.deepEqual(
    validateAdapterDeclaration({
      actions: [actionDescriptor],
      limits: { maxConcurrentActions: 1, maxInputBytes: 4096 },
    }),
    [],
  );
  for (const invalid of [
    { actions: [{ ...actionDescriptor, inputSchema: { ...actionInputSchema, additionalProperties: true } }] },
    { actions: [{ ...actionDescriptor, inputSchema: { ...actionInputSchema, anyOf: [] } }] },
    { actions: [{ ...actionDescriptor, inputSchema: { type: "string", resolvedAtExecution: true } }] },
    { actions: [{ ...actionDescriptor, resultSchema: { type: "string", resolvedAtExecution: true } }] },
    {
      actions: [
        {
          ...actionDescriptor,
          inputSchema: {
            type: "object",
            properties: { target: { type: "string" } },
            required: ["missing"],
            additionalProperties: false,
          },
        },
      ],
    },
    { actions: [{ ...actionDescriptor, id: "Bad Action Id" }] },
    { actions: [actionDescriptor, actionDescriptor] },
    { actions: "not-an-array" },
    { actions: [], unexpected: true },
    {
      actions: [],
      observationKinds: [{ kind: "a", result: { type: "object", properties: {}, additionalProperties: false } }],
    },
    {
      actions: [],
      observationKinds: [
        {
          kind: "a",
          parameters: { type: "object", properties: {}, additionalProperties: false },
          result: { type: "array", items: { type: "string" }, maxItems: 100000 },
        },
      ],
    },
    {
      actions: [],
      observationKinds: [
        {
          kind: "a",
          parameters: { type: "object", properties: {}, additionalProperties: false },
          result: { type: "string" },
        },
        {
          kind: "a",
          parameters: { type: "object", properties: {}, additionalProperties: false },
          result: { type: "string" },
        },
      ],
    },
    { actions: [], limits: { maxConcurrentActions: 0, maxInputBytes: 4096 } },
  ]) {
    assert.ok(validateAdapterDeclaration(invalid).length > 0, JSON.stringify(invalid));
  }
  const observation = validateAdapterDeclaration({
    actions: [],
    observationKinds: [
      {
        kind: "probe_cells",
        parameters: {
          type: "object",
          properties: { limit: { type: "integer", minimum: 1, maximum: 4 } },
          additionalProperties: false,
        },
        result: {
          type: "object",
          properties: { cells: { type: "array", items: { type: "string" }, maxItems: 4 } },
          additionalProperties: false,
        },
      },
    ],
  });
  assert.deepEqual(observation, []);
});

test("adapter runtime data validation catches undeclared shapes after the schema subset passes", () => {
  const schema = {
    type: "object",
    additionalProperties: false,
    required: ["cells"],
    properties: {
      cells: {
        type: "array",
        minItems: 1,
        maxItems: 2,
        items: { type: "string", minLength: 1, maxLength: 8 },
      },
      count: { type: "integer", minimum: 1, maximum: 4 },
      mode: { type: "string", enum: ["a", "b"] },
    },
  };
  assert.deepEqual(validateAdapterData(schema, { cells: ["ok"], count: 2, mode: "a" }), []);
  const invalid = validateAdapterData(schema, { cells: [], count: 1.5, mode: "c", extra: true });
  assert.deepEqual(
    invalid.map((entry) => entry.code).sort(),
    [
      "adapter_data_additional_property",
      "adapter_data_enum_mismatch",
      "adapter_data_min_items",
      "adapter_data_type_mismatch",
    ].sort(),
  );
  assert.deepEqual(
    validateAdapterData(schema, { count: 1 }).map((entry) => entry.code),
    ["adapter_data_required_missing"],
  );
});

test("catalog.publish payload and adapter hello observation kinds use the same closed subset", () => {
  const catalog = {
    catalogRevision: 1,
    actions: [actionDescriptor],
    limits: { maxConcurrentActions: 1, maxInputBytes: 65536 },
  };
  assert.deepEqual(validateAdapterCatalogPublish(catalog), []);
  assert.ok(validateAdapterCatalogPublish({ ...catalog, extra: true }).length > 0);
  assert.ok(validateAdapterCatalogPublish({ ...catalog, catalogRevision: 0 }).length > 0);
  assert.ok(validateAdapterCatalogPublish({ ...catalog, limits: { maxConcurrentActions: 1 } }).length > 0);
  assert.ok(
    validateAdapterCatalogPublish({
      ...catalog,
      actions: [{ ...actionDescriptor, inputSchema: { ...actionInputSchema, additionalProperties: true } }],
    }).length > 0,
  );
  assert.deepEqual(
    validateAdapterObservationKinds([
      {
        kind: "cells",
        parameters: {
          type: "object",
          properties: { limit: { type: "integer", minimum: 1, maximum: 4 } },
          additionalProperties: false,
        },
        result: { type: "string" },
      },
    ]),
    [],
  );
  assert.ok(
    validateAdapterObservationKinds([
      { kind: "cells", parameters: { type: "string", resolvedAtExecution: true }, result: { type: "string" } },
    ]).length > 0,
  );
});

test("core schema and exported vocabulary contain no game-specific names or extra capability", () => {
  const serialized = JSON.stringify({ schemas: GameAdapterSchemas, capabilities: GAME_ADAPTER_CAPABILITIES });
  assert.equal(/stardew|farmhand|cabin|smapi|luanti|minetest/i.test(serialized), false);
  assert.deepEqual(
    [...GAME_ADAPTER_CAPABILITIES],
    ["install", "session", "action", "observation", "speech", "settings", "presentation"],
  );
  assert.equal((GAME_ADAPTER_CAPABILITIES as readonly string[]).includes("program"), false);
  assert.equal("Program" in GameAdapterSchemas, false);
});

test("unknown message types fail closed with no fallback", () => {
  const unknown = { protocol: GAME_ADAPTER_PROTOCOL, type: "program.submit", requestId: "req_1", payload: {} };
  const result = validateGameAdapterMessage(unknown);
  assert.deepEqual(result, { ok: false, reasons: ["game_adapter_message_matches_no_closed_schema"] });
});

function collectSchemaPropertyNames(value: unknown, found: Set<string>): void {
  if (Array.isArray(value)) {
    for (const member of value) collectSchemaPropertyNames(member, found);
    return;
  }
  if (value === null || typeof value !== "object") return;
  const record = value as Record<string, unknown>;
  if (record.properties !== null && typeof record.properties === "object" && !Array.isArray(record.properties)) {
    for (const [name, property] of Object.entries(record.properties as Record<string, unknown>)) {
      found.add(name);
      collectSchemaPropertyNames(property, found);
    }
  }
  for (const [key, child] of Object.entries(record)) {
    if (key !== "properties") collectSchemaPropertyNames(child, found);
  }
}

test("every public schema field has producer, consumer, behavior and test ledger entries", () => {
  const schemaFields = new Set<string>();
  collectSchemaPropertyNames(GameAdapterSchemas, schemaFields);
  assert.deepEqual([...schemaFields].sort(), Object.keys(GAME_ADAPTER_FIELD_LEDGER).sort());
  for (const [field, entry] of Object.entries(GAME_ADAPTER_FIELD_LEDGER)) {
    assert.ok(entry.producer.length > 0, `${field}.producer`);
    assert.ok(entry.consumers.length > 0, `${field}.consumers`);
    assert.ok(entry.behavior.length > 0, `${field}.behavior`);
    assert.ok(entry.tests.length > 0, `${field}.tests`);
  }
});

test("message direction and field ledger ownership agree for every closed schema", () => {
  const schemaNames = Object.keys(GameAdapterSchemas) as (keyof typeof GameAdapterSchemas)[];
  assert.deepEqual(Object.keys(GAME_ADAPTER_MESSAGE_DIRECTIONS).sort(), [...schemaNames].sort());
  const fieldDirections = new Map<string, Set<string>>();
  for (const schemaName of schemaNames) {
    const direction = GAME_ADAPTER_MESSAGE_DIRECTIONS[schemaName];
    const fields = new Set<string>();
    collectSchemaPropertyNames(GameAdapterSchemas[schemaName], fields);
    for (const field of fields) {
      const seen = fieldDirections.get(field) ?? new Set<string>();
      seen.add(direction);
      fieldDirections.set(field, seen);
    }
  }
  const findings: string[] = [];
  for (const [field, directions] of [...fieldDirections].sort(([left], [right]) => left.localeCompare(right))) {
    const entry = GAME_ADAPTER_FIELD_LEDGER[field];
    assert.ok(entry !== undefined, `${field} has a message but no field ledger entry`);
    if (directions.has("both") || (directions.has("adapter_to_host") && directions.has("host_to_adapter"))) {
      if (entry.producer !== "both" || !entry.consumers.includes("host") || !entry.consumers.includes("adapter"))
        findings.push(
          `${field}: appears in both directions but ledger says producer=${entry.producer} consumers=${entry.consumers.join(",")}`,
        );
    } else if (directions.has("adapter_to_host")) {
      if (entry.producer !== "adapter" || !entry.consumers.includes("host") || entry.consumers.includes("adapter"))
        findings.push(
          `${field}: adapter_to_host field has ledger producer=${entry.producer} consumers=${entry.consumers.join(",")}`,
        );
    } else if (directions.has("host_to_adapter")) {
      if (entry.producer !== "host" || !entry.consumers.includes("adapter") || entry.consumers.includes("host"))
        findings.push(
          `${field}: host_to_adapter field has ledger producer=${entry.producer} consumers=${entry.consumers.join(",")}`,
        );
    }
  }
  assert.deepEqual(findings, [], findings.join("; "));
});

test("oversized frames fail before schema matching", () => {
  const oversized = {
    ...actionExecute,
    payload: { ...actionExecute.payload, arguments: { blob: "x".repeat(GAME_ADAPTER_MAX_FRAME_BYTES) } },
  };
  assert.deepEqual(validateGameAdapterMessage(oversized), {
    ok: false,
    reasons: ["game_adapter_message_exceeds_frame_bound"],
  });
});
