import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { Ajv2020 } from "ajv/dist/2020.js";

import {
  GAME_ADAPTER_MAX_FRAME_BYTES,
  GAME_ADAPTER_MESSAGE_DIRECTIONS,
  GAME_ADAPTER_PROTOCOL,
  GAME_ADAPTER_PROTOCOL_VERSION,
  GameAdapterSchemas,
  validateGameAdapterMessage,
} from "./contract.js";

type SchemaArtifact = Readonly<{
  schema: string;
  protocol: string;
  protocolVersion: number;
  maxFrameBytes: number;
  directions: Readonly<Record<string, string>>;
  messages: Readonly<Record<string, unknown>>;
}>;

const ARTIFACT = JSON.parse(
  readFileSync(
    new URL("../../src/game-adapter-contract/generated/game-adapter.schema.v1.json", import.meta.url),
    "utf8",
  ),
) as SchemaArtifact;

const observationFrame = Object.freeze({
  protocol: GAME_ADAPTER_PROTOCOL,
  type: "observation",
  requestId: "evt_json_schema_1",
  sessionId: "ses_json_schema_1",
  seq: 1,
  payload: {
    kind: "probe_cells",
    worldRevision: 11,
    observedAt: "2026-12-20T00:00:00Z",
    data: { cells: ["a1"] },
    rendered: "world event: a1",
  },
});

test("committed JSON Schema artifact is generated from the single TypeScript authority", () => {
  assert.equal(ARTIFACT.schema, "gamebuddy.adapter.json-schema/v1");
  assert.equal(ARTIFACT.protocol, GAME_ADAPTER_PROTOCOL);
  assert.equal(ARTIFACT.protocolVersion, GAME_ADAPTER_PROTOCOL_VERSION);
  assert.equal(ARTIFACT.maxFrameBytes, GAME_ADAPTER_MAX_FRAME_BYTES);
  assert.deepEqual(ARTIFACT.directions, GAME_ADAPTER_MESSAGE_DIRECTIONS);
  assert.deepEqual(ARTIFACT.messages, GameAdapterSchemas);
});

test("an independent Ajv 2020 consumer agrees with the TypeScript validator", () => {
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  const observationValidator = ajv.compile(ARTIFACT.messages.Observation as object);
  assert.equal(observationValidator(observationFrame), true);
  assert.equal(observationValidator({ ...observationFrame, extra: true }), false);
  assert.equal(
    observationValidator({ ...observationFrame, payload: { ...observationFrame.payload, extra: true } }),
    false,
  );
  assert.equal(
    observationValidator({ ...observationFrame, payload: { ...observationFrame.payload, observedAt: "yesterday" } }),
    false,
  );
  for (const schema of Object.values(ARTIFACT.messages)) ajv.compile(schema as object);
  assert.equal(validateGameAdapterMessage(observationFrame).ok, true);
  assert.equal(validateGameAdapterMessage({ ...observationFrame, extra: true }).ok, false);
});
