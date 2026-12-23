import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { Ajv2020 } from "ajv/dist/2020.js";

import {
  GAME_ADAPTER_MESSAGE_DIRECTIONS,
  GAME_ADAPTER_PROTOCOL,
  gameAdapterMessageDirection,
  validateGameAdapterMessage,
} from "./contract.js";

type JsonObject = Record<string, unknown>;

type JsonSchema = Readonly<{
  type?: string;
  const?: unknown;
  anyOf?: readonly JsonSchema[];
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  items?: JsonSchema;
  properties?: Readonly<Record<string, JsonSchema>>;
  required?: readonly string[];
  additionalProperties?: boolean | JsonSchema;
}>;

type SchemaArtifact = Readonly<{
  schema: string;
  protocol: string;
  protocolVersion: number;
  maxFrameBytes: number;
  directions: Readonly<Record<string, string>>;
  messages: Readonly<Record<string, JsonSchema>>;
}>;

type TranscriptEntry = Readonly<{ direction: string; frame: unknown }>;

type Mutation = Readonly<{
  label: string;
  pathParts: readonly (string | number)[];
  replacement: unknown;
}>;

type SchemaReading = {
  legalChecked: number;
  legalAccepted: number;
  mutationsChecked: number;
  mutationsRejected: number;
};

type GateReading = Readonly<{
  failures: readonly string[];
  legalChecked: number;
  legalAccepted: number;
  mutationsChecked: number;
  mutationsRejected: number;
  perSchema: ReadonlyMap<string, SchemaReading>;
}>;

const REPO_ROOT = new URL("../../../", import.meta.url);
const TRANSCRIPT_PATH = "host/src/test-fixtures/luanti-lua-host-probe-transcript.ndjson";
const TRANSCRIPT_PROVENANCE = "tools/luanti-second-implementation/run-host-probe.mjs passed live Luanti host-path run";

const ARTIFACT = JSON.parse(
  readFileSync(new URL("../../contracts/game-adapter.schema.v1.json", import.meta.url), "utf8"),
) as SchemaArtifact;

const SYNTHETIC_LEGAL_FRAMES: readonly unknown[] = Object.freeze([
  {
    protocol: GAME_ADAPTER_PROTOCOL,
    type: "session.reject",
    requestId: "evt_host_reject_1",
    replyTo: "evt_lua_claim_1",
    payload: { code: "claim_refused", detail: "synthetic legal frame for SessionReject schema coverage" },
  },
  {
    protocol: GAME_ADAPTER_PROTOCOL,
    type: "error",
    requestId: "evt_lua_error_1",
    replyTo: "host_1",
    payload: { code: "adapter_error", detail: "synthetic legal frame for Error schema coverage" },
  },
]);

function isJsonObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function formatPath(pathParts: readonly (string | number)[]): string {
  if (pathParts.length === 0) return "$";
  let text = "$";
  for (const part of pathParts) text += typeof part === "number" ? `[${String(part)}]` : `.${part}`;
  return text;
}

function setAtPath(rootValue: unknown, pathParts: readonly (string | number)[], replacement: unknown): unknown {
  if (pathParts.length === 0) return replacement;
  const next = cloneJson(rootValue);
  let cursor: unknown = next;
  for (const part of pathParts.slice(0, -1)) cursor = (cursor as Record<string | number, unknown>)[part];
  const lastPart = pathParts[pathParts.length - 1];
  if (lastPart === undefined) throw new Error("mutation_path_empty");
  (cursor as Record<string | number, unknown>)[lastPart] = replacement;
  return next;
}

function omitKey(value: JsonObject, key: string): JsonObject {
  const copy: JsonObject = {};
  for (const [entryKey, entryValue] of Object.entries(value)) {
    if (entryKey !== key) copy[entryKey] = entryValue;
  }
  return copy;
}

function invalidStringFor(schema: JsonSchema): unknown {
  if (typeof schema.minLength === "number" && schema.minLength > 0) return "";
  if (typeof schema.pattern === "string") return "invalid value!";
  return 123;
}

function invalidConst(constValue: unknown): unknown {
  if (typeof constValue === "number") return constValue + 1;
  if (typeof constValue === "boolean") return !constValue;
  return "__invalid_const__";
}

function collectSchemaMutations(
  schema: JsonSchema | undefined,
  value: unknown,
  pathParts: readonly (string | number)[],
  mutations: Mutation[],
): void {
  if (schema === undefined) return;
  const location = formatPath(pathParts);
  if (Array.isArray(schema.anyOf)) {
    mutations.push({ label: `${location}:anyOf`, pathParts, replacement: "__invalid_union__" });
    return;
  }
  if (schema.const !== undefined) {
    mutations.push({ label: `${location}:const`, pathParts, replacement: invalidConst(schema.const) });
    return;
  }
  if (schema.type === "string") {
    if (typeof schema.maxLength === "number" && schema.maxLength <= 2048) {
      mutations.push({
        label: `${location}:maxLength`,
        pathParts,
        replacement: "x".repeat(schema.maxLength + 1),
      });
    }
    mutations.push({ label: `${location}:string`, pathParts, replacement: invalidStringFor(schema) });
    return;
  }
  if (schema.type === "integer" || schema.type === "number") {
    mutations.push({ label: `${location}:numberType`, pathParts, replacement: "not_a_number" });
    if (typeof schema.minimum === "number") {
      mutations.push({ label: `${location}:minimum`, pathParts, replacement: schema.minimum - 1 });
    }
    if (typeof schema.maximum === "number") {
      mutations.push({ label: `${location}:maximum`, pathParts, replacement: schema.maximum + 1 });
    }
    if (schema.type === "integer") {
      mutations.push({ label: `${location}:integerFraction`, pathParts, replacement: 1.5 });
    }
    return;
  }
  if (schema.type === "boolean") {
    mutations.push({ label: `${location}:boolean`, pathParts, replacement: "not_a_boolean" });
    return;
  }
  if (schema.type === "array") {
    mutations.push({ label: `${location}:arrayType`, pathParts, replacement: {} });
    if (schema.items !== undefined && Array.isArray(value)) {
      value.forEach((item, index) => collectSchemaMutations(schema.items, item, [...pathParts, index], mutations));
    }
    return;
  }
  if (schema.type === "object") {
    if (schema.additionalProperties !== false) {
      mutations.push({ label: `${location}:objectType`, pathParts, replacement: "not_an_object" });
      return;
    }
    if (isJsonObject(value)) {
      mutations.push({
        label: `${location}:additionalProperty`,
        pathParts,
        replacement: { ...value, __unexpected: true },
      });
      for (const key of schema.required ?? []) {
        mutations.push({
          label: `${location}.${key}:required`,
          pathParts,
          replacement: omitKey(value, key),
        });
      }
      for (const [key, childSchema] of Object.entries(schema.properties ?? {})) {
        if (Object.prototype.hasOwnProperty.call(value, key)) {
          collectSchemaMutations(childSchema, value[key], [...pathParts, key], mutations);
        }
      }
    }
  }
}

function mutationsFor(schema: JsonSchema, frame: unknown): readonly Mutation[] {
  const mutations: Mutation[] = [];
  collectSchemaMutations(schema, frame, [], mutations);
  return mutations;
}

function loadTranscriptEntries(): readonly TranscriptEntry[] {
  const raw = readFileSync(new URL(TRANSCRIPT_PATH, REPO_ROOT), "utf8");
  const entries: TranscriptEntry[] = [];
  for (const line of raw.split(/\r?\n/u)) {
    if (line.trim().length === 0) continue;
    const parsed = JSON.parse(line) as unknown;
    if (!isJsonObject(parsed) || typeof parsed.direction !== "string" || !("frame" in parsed)) {
      throw new Error(`transcript_line_missing_direction_or_frame:${line.slice(0, 120)}`);
    }
    entries.push({ direction: parsed.direction, frame: parsed.frame });
  }
  return entries;
}

function directionMatches(schemaDirection: string, transcriptDirection: string): boolean {
  if (schemaDirection === "both") {
    return transcriptDirection === "adapter->host" || transcriptDirection === "host->adapter";
  }
  if (schemaDirection === "adapter_to_host") return transcriptDirection === "adapter->host";
  if (schemaDirection === "host_to_adapter") return transcriptDirection === "host->adapter";
  return false;
}

function buildTypeIndex(): ReadonlyMap<string, string> {
  const index = new Map<string, string>();
  for (const [name, schema] of Object.entries(ARTIFACT.messages)) {
    const literal = schema.properties?.type?.const;
    if (typeof literal !== "string") throw new Error(`gate_c_schema_type_literal_missing:${name}`);
    index.set(literal, name);
  }
  return index;
}

function evaluateGateFrames(
  frames: readonly unknown[],
  schemaNameByType: ReadonlyMap<string, string>,
  validators: ReadonlyMap<string, ReturnType<Ajv2020["compile"]>>,
): GateReading {
  const failures: string[] = [];
  const perSchema = new Map<string, SchemaReading>();
  let legalChecked = 0;
  let legalAccepted = 0;
  let mutationsChecked = 0;
  let mutationsRejected = 0;
  for (const [index, frame] of frames.entries()) {
    legalChecked += 1;
    const type = isJsonObject(frame) && typeof frame.type === "string" ? frame.type : null;
    const schemaName = type === null ? undefined : schemaNameByType.get(type);
    if (type === null || schemaName === undefined) {
      failures.push(`frame[${String(index)}]: unknown_or_missing_type:${String(type)}`);
      continue;
    }
    const schema = ARTIFACT.messages[schemaName];
    const validator = validators.get(schemaName);
    if (schema === undefined || validator === undefined) {
      failures.push(`frame[${String(index)}]:${type}: schema_not_compiled:${schemaName}`);
      continue;
    }
    const reading = perSchema.get(schemaName) ?? {
      legalChecked: 0,
      legalAccepted: 0,
      mutationsChecked: 0,
      mutationsRejected: 0,
    };
    perSchema.set(schemaName, reading);
    reading.legalChecked += 1;
    const ajvAccepted = validator(frame) === true;
    const production = validateGameAdapterMessage(frame);
    if (!ajvAccepted) {
      const errors = (validator.errors ?? [])
        .map((entry) => `${entry.instancePath || "$"}:${entry.keyword}`)
        .slice(0, 4);
      failures.push(`frame[${String(index)}]:${type}: ajv rejected legal frame: ${errors.join(",")}`);
    }
    if (!production.ok) {
      failures.push(
        `frame[${String(index)}]:${type}: production validator rejected legal frame: ${production.reasons.join(",")}`,
      );
    } else if (production.type !== type) {
      failures.push(`frame[${String(index)}]:${type}: production validator reported ${production.type}`);
    }
    if (ajvAccepted && production.ok) {
      reading.legalAccepted += 1;
      legalAccepted += 1;
    }
    const mutations = mutationsFor(schema, frame);
    if (mutations.length === 0) {
      failures.push(`frame[${String(index)}]:${type}: schema ${schemaName} yielded no schema-derived mutation`);
    }
    for (const mutation of mutations) {
      mutationsChecked += 1;
      reading.mutationsChecked += 1;
      const mutated = setAtPath(frame, mutation.pathParts, mutation.replacement);
      if (JSON.stringify(mutated) === JSON.stringify(frame)) {
        failures.push(`frame[${String(index)}]:${type}: mutation ${mutation.label} did not change the frame`);
        continue;
      }
      const ajvRejected = validator(mutated) === false;
      const productionRejected = validateGameAdapterMessage(mutated).ok === false;
      if (ajvRejected && productionRejected) {
        reading.mutationsRejected += 1;
        mutationsRejected += 1;
      } else {
        failures.push(
          `frame[${String(index)}]:${type}: mutation ${mutation.label} accepted by ${[
            ajvRejected ? null : "ajv",
            productionRejected ? null : "production_validator",
          ]
            .filter((entry) => entry !== null)
            .join("+")}`,
        );
      }
    }
  }
  for (const schemaName of Object.keys(ARTIFACT.messages)) {
    const reading = perSchema.get(schemaName);
    if (reading === undefined) failures.push(`schema ${schemaName}: no legal frame examined`);
    else if (reading.legalAccepted !== reading.legalChecked)
      failures.push(
        `schema ${schemaName}: legal frames accepted ${String(reading.legalAccepted)}/${String(reading.legalChecked)}`,
      );
  }
  return { failures, legalChecked, legalAccepted, mutationsChecked, mutationsRejected, perSchema };
}

test("Gate C artifact gate accepts the committed real Lua transcript and rejects schema-derived mutations across all message schemas", (t) => {
  const transcript = loadTranscriptEntries();
  assert.notEqual(transcript.length, 0, `${TRANSCRIPT_PROVENANCE}: transcript fixture must carry frames`);
  assert.deepEqual(
    ARTIFACT.directions,
    GAME_ADAPTER_MESSAGE_DIRECTIONS,
    "schema artifact directions must equal the contract authority",
  );
  const schemaNameByType = buildTypeIndex();
  const directionFailures = transcript
    .map((entry, index) => {
      const type = isJsonObject(entry.frame) && typeof entry.frame.type === "string" ? entry.frame.type : null;
      const schemaName = type === null ? undefined : schemaNameByType.get(type);
      if (schemaName === undefined) return `transcript[${String(index)}]: unknown frame type ${String(type)}`;
      const schemaDirection = ARTIFACT.directions[schemaName] ?? "";
      if (schemaDirection !== gameAdapterMessageDirection(type as never))
        return `transcript[${String(index)}]: direction authority mismatch for ${type}`;
      if (!directionMatches(schemaDirection, entry.direction))
        return `transcript[${String(index)}]: ${type} direction ${entry.direction} disagrees with ${schemaDirection}`;
      return null;
    })
    .filter((entry): entry is string => entry !== null);
  assert.deepEqual(directionFailures, [], `real Lua transcript direction failures: ${directionFailures.join("; ")}`);

  const ajv = new Ajv2020({ allErrors: true, strict: true });
  const validators = new Map<string, ReturnType<Ajv2020["compile"]>>();
  for (const [name, schema] of Object.entries(ARTIFACT.messages)) validators.set(name, ajv.compile(schema as object));

  const frames = [...transcript.map((entry) => entry.frame), ...SYNTHETIC_LEGAL_FRAMES];
  const reading = evaluateGateFrames(frames, schemaNameByType, validators);
  assert.deepEqual(reading.failures, [], `Gate C schema artifact failures:\n${reading.failures.join("\n")}`);
  assert.equal(reading.legalChecked, frames.length, "every legal frame must be examined");
  assert.equal(reading.legalAccepted, frames.length, "every legal frame must pass Ajv and the production validator");
  assert.equal(
    reading.mutationsRejected,
    reading.mutationsChecked,
    "every schema-derived mutation must be rejected by both Ajv and the production validator",
  );
  assert.equal(
    reading.perSchema.size,
    Object.keys(ARTIFACT.messages).length,
    "every message schema must have an examined legal frame",
  );
  const unmutatedSchemas = [...reading.perSchema.entries()]
    .filter(([, entry]) => entry.mutationsChecked === 0)
    .map(([name]) => name);
  assert.deepEqual(unmutatedSchemas, [], `schemas with no schema-derived mutation: ${unmutatedSchemas.join(",")}`);
  t.diagnostic(
    `gate_c_schema_artifact: examined ${String(Object.keys(ARTIFACT.messages).length)} schemas, ${String(transcript.length)} real Lua transcript frames (${TRANSCRIPT_PROVENANCE}), ${String(SYNTHETIC_LEGAL_FRAMES.length)} synthetic legal frames, ${String(reading.mutationsChecked)} schema-derived mutations rejected`,
  );
});

test("Gate C gate names a legal-frame mismatch and a missing schema legal frame", () => {
  const transcript = loadTranscriptEntries();
  const schemaNameByType = buildTypeIndex();
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  const validators = new Map<string, ReturnType<Ajv2020["compile"]>>();
  for (const [name, schema] of Object.entries(ARTIFACT.messages)) validators.set(name, ajv.compile(schema as object));

  const legalFrames = [...transcript.map((entry) => entry.frame), ...SYNTHETIC_LEGAL_FRAMES];
  const tampered = cloneJson(legalFrames[0]);
  if (!isJsonObject(tampered)) throw new Error("gate_c_fixture_frame_not_object");
  tampered.__unexpected = true;
  const tamperedReading = evaluateGateFrames([...legalFrames, tampered], schemaNameByType, validators);
  assert.match(
    tamperedReading.failures.join("\n"),
    /ajv rejected legal frame/u,
    "a tampered legal frame must make the Ajv side red",
  );
  assert.match(
    tamperedReading.failures.join("\n"),
    /production validator rejected legal frame/u,
    "a tampered legal frame must make the production validator side red",
  );

  const transcriptOnly = transcript.map((entry) => entry.frame);
  const uncoveredReading = evaluateGateFrames(transcriptOnly, schemaNameByType, validators);
  assert.match(
    uncoveredReading.failures.join("\n"),
    /schema SessionReject: no legal frame examined/u,
    "a schema without an examined legal frame must be named",
  );
  assert.match(
    uncoveredReading.failures.join("\n"),
    /schema Error: no legal frame examined/u,
    "a second schema without an examined legal frame must be named",
  );
});
