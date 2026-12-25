import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../..");

export const SCHEMA_ARTIFACT_PATH = path.join(repoRoot, "host/contracts/game-adapter.schema.v1.json");

function loadAjv2020() {
  const requireFromHost = createRequire(path.join(repoRoot, "host/package.json"));
  const moduleExports = requireFromHost("ajv/dist/2020.js");
  return moduleExports.Ajv2020 ?? moduleExports.default;
}

function formatPath(pathParts) {
  if (pathParts.length === 0) return "$";
  let text = "$";
  for (const part of pathParts) text += typeof part === "number" ? `[${String(part)}]` : `.${part}`;
  return text;
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function setAtPath(rootValue, pathParts, replacement) {
  if (pathParts.length === 0) return replacement;
  const next = cloneJson(rootValue);
  let cursor = next;
  for (let index = 0; index < pathParts.length - 1; index += 1) cursor = cursor[pathParts[index]];
  cursor[pathParts[pathParts.length - 1]] = replacement;
  return next;
}

function omitKey(value, key) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
  const copy = { ...value };
  delete copy[key];
  return copy;
}

function invalidStringFor(schema) {
  if (typeof schema.minLength === "number" && schema.minLength > 0) return "";
  if (typeof schema.pattern === "string") return "invalid value!";
  return 123;
}

function invalidConst(constValue) {
  if (typeof constValue === "number") return constValue + 1;
  if (typeof constValue === "boolean") return !constValue;
  return "__invalid_const__";
}

function collectSchemaMutations(schema, value, pathParts, mutations) {
  if (schema === null || typeof schema !== "object") return;
  if (Array.isArray(schema.anyOf)) {
    mutations.push({ label: `${formatPath(pathParts)}:anyOf`, pathParts, replacement: "__invalid_union__" });
    return;
  }
  if (schema.const !== undefined) {
    mutations.push({ label: `${formatPath(pathParts)}:const`, pathParts, replacement: invalidConst(schema.const) });
    return;
  }
  if (schema.type === "string") {
    if (typeof schema.maxLength === "number" && schema.maxLength <= 2048) {
      mutations.push({
        label: `${formatPath(pathParts)}:maxLength`,
        pathParts,
        replacement: "x".repeat(schema.maxLength + 1),
      });
    }
    mutations.push({
      label: `${formatPath(pathParts)}:string`,
      pathParts,
      replacement: invalidStringFor(schema),
    });
    return;
  }
  if (schema.type === "integer" || schema.type === "number") {
    mutations.push({ label: `${formatPath(pathParts)}:numberType`, pathParts, replacement: "not_a_number" });
    if (typeof schema.minimum === "number") {
      mutations.push({ label: `${formatPath(pathParts)}:minimum`, pathParts, replacement: schema.minimum - 1 });
    }
    if (schema.type === "integer") {
      mutations.push({ label: `${formatPath(pathParts)}:integerFraction`, pathParts, replacement: 1.5 });
    }
    return;
  }
  if (schema.type === "boolean") {
    mutations.push({ label: `${formatPath(pathParts)}:boolean`, pathParts, replacement: "not_a_boolean" });
    return;
  }
  if (schema.type === "array") {
    mutations.push({ label: `${formatPath(pathParts)}:arrayType`, pathParts, replacement: {} });
    if (schema.items !== undefined && Array.isArray(value)) {
      value.forEach((item, index) => collectSchemaMutations(schema.items, item, [...pathParts, index], mutations));
    }
    return;
  }
  if (schema.type === "object") {
    const closed = schema.additionalProperties === false;
    if (!closed) {
      mutations.push({ label: `${formatPath(pathParts)}:objectType`, pathParts, replacement: "not_an_object" });
      return;
    }
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      mutations.push({
        label: `${formatPath(pathParts)}:additionalProperty`,
        pathParts,
        replacement: { ...value, __unexpected: true },
      });
      const required = Array.isArray(schema.required) ? schema.required : [];
      for (const key of required) {
        mutations.push({
          label: `${formatPath(pathParts)}.${key}:required`,
          pathParts,
          replacement: omitKey(value, key),
        });
      }
      if (schema.properties && typeof schema.properties === "object") {
        for (const [key, childSchema] of Object.entries(schema.properties)) {
          if (Object.prototype.hasOwnProperty.call(value, key)) {
            collectSchemaMutations(childSchema, value[key], [...pathParts, key], mutations);
          }
        }
      }
    }
    return;
  }
  if (!schema.type && !schema.const && !schema.anyOf && schema.patternProperties === undefined) {
    return;
  }
  mutations.push({ label: `${formatPath(pathParts)}:unknown`, pathParts, replacement: "__invalid__" });
}

export function createGateCSchemaValidator(artifactPath = SCHEMA_ARTIFACT_PATH) {
  const artifact = JSON.parse(readFileSync(artifactPath, "utf8"));
  const Ajv2020 = loadAjv2020();
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  const schemaNameByType = new Map();
  const validators = new Map();
  for (const [name, schema] of Object.entries(artifact.messages)) {
    const literal = schema?.properties?.type?.const;
    if (typeof literal !== "string") throw new Error(`gate_c_schema_type_literal_missing:${name}`);
    schemaNameByType.set(literal, name);
    validators.set(name, ajv.compile(schema));
  }

  function validateFrame(frame) {
    if (frame === null || typeof frame !== "object" || Array.isArray(frame) || typeof frame.type !== "string") {
      return { ok: false, schemaName: null, errors: ["frame_type_missing"] };
    }
    const schemaName = schemaNameByType.get(frame.type);
    if (schemaName === undefined) {
      return { ok: false, schemaName: null, errors: [`unknown_message_type:${frame.type}`] };
    }
    const validator = validators.get(schemaName);
    const ok = validator(frame) === true;
    return {
      ok,
      schemaName,
      errors: ok
        ? []
        : (validator.errors ?? []).slice(0, 4).map((entry) => `${entry.instancePath || "$"}:${entry.keyword}`),
    };
  }

  function mutationsFor(frame) {
    if (frame === null || typeof frame !== "object" || typeof frame.type !== "string") return [];
    const schemaName = schemaNameByType.get(frame.type);
    if (schemaName === undefined) return [];
    const schema = artifact.messages[schemaName];
    const mutations = [];
    collectSchemaMutations(schema, frame, [], mutations);
    return mutations.map((mutation) => ({
      label: mutation.label,
      frame: setAtPath(frame, mutation.pathParts, mutation.replacement),
    }));
  }

  function validateFrames(frames) {
    const failures = [];
    const mutationFailures = [];
    const perType = {};
    let legalChecked = 0;
    let mutationsChecked = 0;
    let mutationsRejected = 0;
    for (const frame of frames) {
      const legal = validateFrame(frame);
      legalChecked += 1;
      const type = typeof frame?.type === "string" ? frame.type : "<missing>";
      const entry = (perType[type] ??= { legal: 0, legalAccepted: 0, mutations: 0, mutationsRejected: 0 });
      entry.legal += 1;
      if (legal.ok) entry.legalAccepted += 1;
      else failures.push({ kind: "legal_frame_rejected", type, errors: legal.errors });
      for (const mutation of mutationsFor(frame)) {
        mutationsChecked += 1;
        entry.mutations += 1;
        if (!validateFrame(mutation.frame).ok) {
          mutationsRejected += 1;
          entry.mutationsRejected += 1;
        } else {
          mutationFailures.push({ kind: "mutated_frame_accepted", type, mutation: mutation.label });
        }
      }
    }
    return {
      artifactPath,
      artifactProtocol: artifact.protocol,
      artifactProtocolVersion: artifact.protocolVersion,
      schemaCount: Object.keys(artifact.messages).length,
      legalChecked,
      legalAccepted: legalChecked - failures.length,
      mutationsChecked,
      mutationsRejected,
      failures,
      mutationFailures,
      perType,
      ok: failures.length === 0 && mutationFailures.length === 0 && legalChecked > 0 && mutationsChecked > 0,
    };
  }

  function validateTranscriptFile(transcriptPath) {
    const raw = readFileSync(transcriptPath, "utf8");
    const frames = [];
    const invalidLines = [];
    for (const line of raw.split(/\r?\n/u)) {
      if (line.trim().length === 0) continue;
      try {
        const entry = JSON.parse(line);
        const frame = entry && typeof entry === "object" && "frame" in entry ? entry.frame : entry;
        frames.push(frame);
      } catch {
        invalidLines.push(line.slice(0, 200));
      }
    }
    const summary = validateFrames(frames);
    return { ...summary, transcriptPath, invalidLines };
  }

  return {
    artifact,
    schemaNameByType,
    validateFrame,
    mutationsFor,
    validateFrames,
    validateTranscriptFile,
  };
}
