#!/usr/bin/env node
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NOT_MEASURED, buildLatencyReport, percentileNearestRank } from "./voice-latency-timeline.mjs";
export const PILOT_SCHEMA = "gamebuddy-voice-s2s-pilot/v1";
export const MAX_TURN_DURATION_MS = 45_000;
export const MAX_SESSION_DURATION_MS = 600_000;
export const MAX_COST_USD = 2.0;
export const MAX_RECONNECT_RETRIES = 2;
export const TRANSCRIPT_CONSISTENCY_MIN_SIMILARITY = 0.85;
export const PILOT_LIMITS = Object.freeze({
  maxTurnDurationMs: MAX_TURN_DURATION_MS,
  maxSessionDurationMs: MAX_SESSION_DURATION_MS,
  maxCostUsd: MAX_COST_USD,
  maxReconnectRetries: MAX_RECONNECT_RETRIES,
});
export const LATENCY_SEGMENT_FIELDS = Object.freeze([
  "turnStartToFirstAudioMs",
  "userSpeechEndToFirstAudioMs",
  "firstAudioToFirstAudibleMs",
  "userSpeechEndToTurnCompleteMs",
]);
export const PRIMARY_FIRST_AUDIO_FIELD = "userSpeechEndToFirstAudioMs";
export const PILOT_SCENARIOS = Object.freeze([
  Object.freeze({
    id: "memory-recall-greeting",
    category: "companion_memory",
    userUtterance: "你还记得我最喜欢什么作物吗？",
    memoryReference: "玩家曾提到最喜欢防风草，并在春季第一天种下。",
    expectedReplyIntent: "回忆玩家偏好并自然回应",
    expectedToolCalls: Object.freeze([]),
  }),
  Object.freeze({
    id: "water-crop-tool",
    category: "tool_task",
    userUtterance: "帮我给农场里的防风草浇水。",
    memoryReference: "玩家今天在农场种下了防风草，当前位于农场。",
    expectedReplyIntent: "调用真实浇水工具并在成功后报告",
    expectedToolCalls: Object.freeze([
      Object.freeze({
        name: "stardew.water_crop",
        requiredArgumentKeys: Object.freeze(["crop", "location"]),
      }),
    ]),
  }),
  Object.freeze({
    id: "gift-delivery-tool",
    category: "tool_task",
    userUtterance: "请把一株防风草送给艾米丽，她喜欢什么花？",
    memoryReference: "玩家背包里有一株防风草，艾米丽的生日快到了。",
    expectedReplyIntent: "调用真实送礼工具并引用记忆",
    expectedToolCalls: Object.freeze([
      Object.freeze({
        name: "stardew.give_gift",
        requiredArgumentKeys: Object.freeze(["item", "target"]),
      }),
    ]),
  }),
]);
export const PROVIDER_IDS = Object.freeze([
  "openai-realtime",
  "gemini-live",
  "qwen3-omni",
  "minicpm-o",
  "doubao-realtime",
]);
const providerSpec = (id, label, credentialEnv, estimatedCostPerMinuteUsd) =>
  Object.freeze({ id, label, credentialEnv: Object.freeze([credentialEnv]), estimatedCostPerMinuteUsd });
export const PROVIDER_SPECS = Object.freeze({
  "openai-realtime": providerSpec("openai-realtime", "OpenAI Realtime", "OPENAI_API_KEY", 0.3),
  "gemini-live": providerSpec("gemini-live", "Gemini Live", "GEMINI_API_KEY", 0.2),
  "qwen3-omni": providerSpec("qwen3-omni", "Qwen3-Omni Realtime", "DASHSCOPE_API_KEY", 0.1),
  "minicpm-o": providerSpec("minicpm-o", "MiniCPM-o API", "MINICPM_API_KEY", 0.05),
  "doubao-realtime": providerSpec("doubao-realtime", "Doubao Realtime", "DOUBAO_API_KEY", 0.08),
});
export const P0C_BASELINE_FIXTURE_JSONL = `${[
  {
    inputId: "p0c-base-1",
    surface: "chat",
    ttsPath: "v1_queue",
    pttDownAtMs: 1000,
    pttReleasedAtMs: 1200,
    asrFinalAtMs: 1500,
    llmFirstVisibleTokenAtMs: 1700,
    ttsFirstChunkAtMs: 1900,
    firstAudiblePcmAtMs: 2050,
  },
  {
    inputId: "p0c-base-2",
    surface: "chat",
    ttsPath: "v1_queue",
    pttDownAtMs: 2000,
    pttReleasedAtMs: 2100,
    asrFinalAtMs: 2400,
    llmFirstVisibleTokenAtMs: 2600,
    ttsFirstChunkAtMs: 2800,
    firstAudiblePcmAtMs: 3000,
  },
  {
    inputId: "p0c-base-3",
    surface: "chat",
    ttsPath: "v1_queue",
    pttDownAtMs: 3000,
    pttReleasedAtMs: 3200,
    asrFinalAtMs: 3600,
    llmFirstVisibleTokenAtMs: 3900,
    ttsFirstChunkAtMs: 4200,
    firstAudiblePcmAtMs: 4500,
  },
]
  .map((line) => JSON.stringify(line))
  .join("\n")}\n`;
function simulatedTranscript(scenario) {
  if (scenario.id === "memory-recall-greeting") return "当然记得，你最喜欢防风草。";
  if (scenario.id === "water-crop-tool") return "好的，已经帮你给防风草浇水了。";
  if (scenario.id === "gift-delivery-tool") return "好的，已经帮你把防风草送给艾米丽了。";
  return "好的，我记住了。";
}
function simulatedCallArguments(name) {
  if (name === "stardew.water_crop") return { crop: "parsnip", location: "farm" };
  if (name === "stardew.give_gift") return { item: "parsnip", target: "emily" };
  return {};
}
function simulatedToolCalls(scenario, index) {
  return scenario.expectedToolCalls.map((expected, callIndex) => ({
    id: `sim-${scenario.id}-${index}-${callIndex}`,
    name: expected.name,
    arguments: simulatedCallArguments(expected.name),
    authentic: expected.name.startsWith("stardew."),
  }));
}
const simulatedLatency = (turnStart, speechEnd, audible, complete) =>
  Object.freeze({
    turnStartToFirstAudioMs: turnStart,
    userSpeechEndToFirstAudioMs: speechEnd,
    firstAudioToFirstAudibleMs: audible,
    userSpeechEndToTurnCompleteMs: complete,
  });
const SIMULATED_LATENCY = Object.freeze([
  simulatedLatency(820, 650, 80, 1500),
  simulatedLatency(880, 700, 100, 1700),
  simulatedLatency(760, 620, 90, 1600),
]);
const SIMULATED_BARGE_IN = Object.freeze([
  Object.freeze({ supported: true, interrupted: false, latencyMs: 280, audioStopped: true }),
  Object.freeze({ supported: true, interrupted: true, latencyMs: 320, audioStopped: true }),
  Object.freeze({ supported: true, interrupted: false, latencyMs: 300, audioStopped: true }),
]);
export function createSimulatedTurn(scenario, index = 0, overrides = {}) {
  const slot = index % 3;
  const finalTranscript = overrides.finalTranscript ?? simulatedTranscript(scenario);
  const audioTranscript = overrides.audioTranscript ?? finalTranscript;
  const latencyMs = { ...SIMULATED_LATENCY[slot], ...(overrides.latency ?? {}) };
  return {
    status: "measured",
    turnDurationMs: overrides.turnDurationMs ?? [1900, 2100, 2000][slot],
    latencyMs,
    finalTranscript,
    audioTranscript,
    toolCalls: overrides.toolCalls ?? simulatedToolCalls(scenario, index),
    bargeIn: overrides.bargeIn ?? SIMULATED_BARGE_IN[slot],
    estimatedCostUsd: overrides.estimatedCostUsd ?? [0.12, 0.14, 0.13][slot],
    network: overrides.network ?? { reachable: NOT_MEASURED, classification: "offline_simulation" },
    ...(overrides.extra ?? {}),
  };
}
export function createSimulatedProviderAdapter({ providerId = "openai-realtime", turnFactory = null, readiness } = {}) {
  return {
    id: providerId,
    simulated: true,
    readiness:
      readiness ??
      Object.freeze({
        providerId,
        ready: true,
        missingCredentials: Object.freeze([]),
        networkReachability: NOT_MEASURED,
      }),
    async runTurn(context) {
      if (typeof turnFactory !== "function") {
        return createSimulatedTurn(context.scenario, context.turnIndex);
      }
      const produced = await turnFactory(context);
      if (produced && typeof produced === "object" && typeof produced.status === "string") return produced;
      return createSimulatedTurn(context.scenario, context.turnIndex, produced ?? {});
    },
  };
}
export function readProviderReadiness(providerId, env = {}) {
  const spec = PROVIDER_SPECS[providerId];
  if (!spec) throw new RangeError(`unknown provider: ${providerId}`);
  const safeEnv = env && typeof env === "object" ? env : {};
  const missingCredentials = spec.credentialEnv.filter(
    (name) => typeof safeEnv[name] !== "string" || safeEnv[name].trim() === "",
  );
  return {
    providerId,
    ready: missingCredentials.length === 0,
    missingCredentials,
    networkReachability: NOT_MEASURED,
  };
}
function readProviderCredential(spec, env) {
  for (const name of spec.credentialEnv) {
    const value = env?.[name];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return null;
}
export function createProviderAdapter(providerId, { env = process.env, transport = null } = {}) {
  const spec = PROVIDER_SPECS[providerId];
  if (!spec) throw new RangeError(`unknown provider: ${providerId}`);
  const readiness = readProviderReadiness(providerId, env);
  return {
    id: providerId,
    simulated: false,
    spec,
    readiness,
    async runTurn(context) {
      const scenarioId = context?.scenario?.id ?? NOT_MEASURED;
      if (!readiness.ready) {
        return {
          status: NOT_MEASURED,
          providerId,
          scenarioId,
          turnIndex: context?.turnIndex ?? NOT_MEASURED,
          failure: {
            code: "missing_provider_credentials",
            classification: NOT_MEASURED,
            missingCredentials: readiness.missingCredentials,
            retryable: false,
          },
        };
      }
      if (!transport || typeof transport.runTurn !== "function") {
        return {
          status: "failed",
          providerId,
          scenarioId,
          turnIndex: context?.turnIndex ?? NOT_MEASURED,
          failure: {
            code: "live_transport_not_configured",
            classification: "provider_transport_unavailable",
            retryable: false,
          },
        };
      }
      const credential = readProviderCredential(spec, env);
      const raw = await transport.runTurn({
        providerId,
        scenario: context?.scenario,
        turnIndex: context?.turnIndex ?? 0,
        turnId: context?.turnId,
        timeoutMs: context?.timeoutMs,
        signal: context?.signal,
        credential,
      });
      if (!raw || typeof raw !== "object") {
        return {
          status: "failed",
          providerId,
          scenarioId,
          turnIndex: context?.turnIndex ?? NOT_MEASURED,
          failure: {
            code: "invalid_provider_response",
            classification: "provider_error",
            retryable: false,
          },
        };
      }
      return {
        ...raw,
        status: typeof raw.status === "string" ? raw.status : "measured",
        providerId,
        scenarioId,
        turnIndex: context?.turnIndex ?? NOT_MEASURED,
      };
    },
  };
}
const SENSITIVE_KEY_PATTERN =
  /^(?:api[-_]?key|authorization|proxy-authorization|x-api-key|access[-_]?token|refresh[-_]?token|token|secret|client[-_]?secret|password|cookie|set-cookie|headers)$/i;
const RAW_AUDIO_KEY_PATTERN =
  /^(?:audioBase64|pcmBase64|rawAudioBase64|rawAudio|rawPcm|audioBytes|pcmBytes|audioData|audioBuffer|audioChunks|audioBase64Chunks|pcm)$/i;
const SENSITIVE_TEXT_KEY_PATTERN =
  /^(?:finalTranscript|audioTranscript|transcript|userUtterance|memoryReference|prompt|responseText)$/i;
const REDACTION_PATTERNS = Object.freeze([
  Object.freeze({ pattern: /Bearer\s+[A-Za-z0-9._~+/=-]+/gi, replacement: "Bearer [REDACTED]" }),
  Object.freeze({ pattern: /\bsk-[A-Za-z0-9_-]{6,}\b/g, replacement: "[REDACTED]" }),
  Object.freeze({
    pattern: /data:audio\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi,
    replacement: "[REDACTED_AUDIO]",
  }),
  Object.freeze({ pattern: /\b[A-Za-z0-9+/]{80,}={0,2}\b/g, replacement: "[REDACTED]" }),
]);
export function sanitizeStringForLog(value) {
  let output = String(value);
  for (const { pattern, replacement } of REDACTION_PATTERNS) {
    output = output.replace(pattern, replacement);
  }
  return output;
}
function sanitizeValue(value, seen) {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return sanitizeStringForLog(value);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "function" || typeof value === "symbol") return "[UNSERIALIZABLE]";
  if (value instanceof AbortController) return "[UNSERIALIZABLE]";
  if (Buffer.isBuffer(value) || value instanceof Uint8Array || value instanceof ArrayBuffer) {
    return "[REDACTED_AUDIO]";
  }
  if (typeof value !== "object") return String(value);
  if (seen.has(value)) return "[CYCLE]";
  seen.add(value);
  if (Array.isArray(value)) {
    if (
      value.length >= 8 &&
      value.every((item) => typeof item === "number" && Number.isFinite(item) && item >= 0 && item <= 255)
    ) {
      seen.delete(value);
      return "[REDACTED_AUDIO]";
    }
    const result = value.map((item) => sanitizeValue(item, seen));
    seen.delete(value);
    return result;
  }
  const output = {};
  for (const [key, item] of Object.entries(value)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      output[key] = "[REDACTED]";
    } else if (RAW_AUDIO_KEY_PATTERN.test(key)) {
      output[key] = "[REDACTED_AUDIO]";
    } else if (SENSITIVE_TEXT_KEY_PATTERN.test(key)) {
      output[key] = "[REDACTED_TEXT]";
    } else {
      output[key] = sanitizeValue(item, seen);
    }
  }
  seen.delete(value);
  return output;
}
export function sanitizeForLog(value) {
  return sanitizeValue(value, new WeakSet());
}
export function createSanitizedLogger(sink = (line) => process.stderr.write(`${line}\n`)) {
  const write = (message) => {
    const text = typeof message === "string" ? sanitizeStringForLog(message) : JSON.stringify(sanitizeForLog(message));
    sink(text);
  };
  return {
    info(message) {
      write(message);
    },
    error(message) {
      write(message);
    },
  };
}
export function createEphemeralAudioWorkspace({ tmpRoot = tmpdir(), prefix = "gamebuddy-voice-s2s-pilot-" } = {}) {
  const dir = mkdtempSync(join(tmpRoot, prefix));
  let cleaned = false;
  let artifacts = 0;
  let bytes = 0;
  return {
    dir,
    writeArtifact(name, data) {
      const safeName = String(name).replace(/[^A-Za-z0-9_.-]/g, "_");
      const payload =
        typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.isBuffer(data) ? data : Buffer.from(data);
      writeFileSync(join(dir, safeName), payload);
      artifacts += 1;
      bytes += payload.byteLength;
      return payload.byteLength;
    },
    cleanup() {
      if (cleaned) return;
      rmSync(dir, { recursive: true, force: true });
      cleaned = true;
    },
    summary() {
      return { artifacts, bytes, cleaned };
    },
  };
}
export async function withEphemeralAudioWorkspace(fn, options = {}) {
  const workspace = createEphemeralAudioWorkspace(options);
  try {
    return await fn(workspace);
  } finally {
    workspace.cleanup();
  }
}
export function createPilotGuard(options = {}) {
  const limits = Object.freeze({
    maxTurnDurationMs: options.maxTurnDurationMs ?? MAX_TURN_DURATION_MS,
    maxSessionDurationMs: options.maxSessionDurationMs ?? MAX_SESSION_DURATION_MS,
    maxCostUsd: options.maxCostUsd ?? MAX_COST_USD,
    maxReconnectRetries: options.maxReconnectRetries ?? MAX_RECONNECT_RETRIES,
  });
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  const sessionStartedAtMs = now();
  let cumulativeTurnDurationMs = 0;
  let cumulativeCostUsd = 0;
  let reconnectAttempts = 0;
  let currentTurn = null;
  let halted = null;
  const events = [];
  const elapsedMs = () => Math.max(Math.max(0, now() - sessionStartedAtMs), cumulativeTurnDurationMs);
  const record = (event) => {
    events.push({ ...event });
  };
  const halt = (code, details = {}) => {
    if (!halted) halted = { code, ...details };
    record({ code, ...details, halted: true });
  };
  return {
    limits,
    events,
    beginTurn(turnId) {
      const elapsed = elapsedMs();
      if (elapsed >= limits.maxSessionDurationMs) {
        const code = "session_duration_cap_exceeded";
        halt(code, { turnId });
        return { allowed: false, code, elapsedMs: elapsed };
      }
      if (cumulativeCostUsd >= limits.maxCostUsd) {
        const code = "cost_cap_exceeded";
        halt(code, { turnId, cumulativeCostUsd });
        return { allowed: false, code, elapsedMs: elapsed, cumulativeCostUsd };
      }
      const remainingSessionMs = limits.maxSessionDurationMs - elapsed;
      const timeoutMs = Math.min(limits.maxTurnDurationMs, remainingSessionMs);
      const timeoutCode =
        remainingSessionMs < limits.maxTurnDurationMs ? "session_duration_cap_exceeded" : "turn_duration_cap_exceeded";
      currentTurn = { turnId, startedAtMs: now(), timeoutMs, timeoutCode };
      return { allowed: true, timeoutMs, timeoutCode };
    },
    completeTurn({ turnId, durationMs = 0, costUsd = 0 } = {}) {
      const observedDuration = Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : 0;
      const observedCost = Number.isFinite(costUsd) && costUsd >= 0 ? costUsd : 0;
      if (currentTurn && (!turnId || currentTurn.turnId === turnId)) currentTurn = null;
      cumulativeTurnDurationMs += observedDuration;
      cumulativeCostUsd = Math.round((cumulativeCostUsd + observedCost) * 1e6) / 1e6;
      const elapsed = elapsedMs();
      if (observedDuration > limits.maxTurnDurationMs) {
        const code = "turn_duration_cap_exceeded";
        halt(code, { turnId, durationMs: observedDuration });
        return { ok: false, code, elapsedMs: elapsed, cumulativeCostUsd };
      }
      if (cumulativeCostUsd > limits.maxCostUsd) {
        const code = "cost_cap_exceeded";
        halt(code, { turnId, cumulativeCostUsd, costUsd: observedCost });
        return { ok: false, code, elapsedMs: elapsed, cumulativeCostUsd };
      }
      if (elapsed > limits.maxSessionDurationMs) {
        const code = "session_duration_cap_exceeded";
        halt(code, { turnId, elapsedMs: elapsed });
        return { ok: false, code, elapsedMs: elapsed, cumulativeCostUsd };
      }
      return { ok: true, elapsedMs: elapsed, cumulativeCostUsd };
    },
    failTurn({ turnId, code = "turn_duration_cap_exceeded", durationMs = 0 } = {}) {
      if (currentTurn && (!turnId || currentTurn.turnId === turnId)) currentTurn = null;
      if (Number.isFinite(durationMs) && durationMs > 0) cumulativeTurnDurationMs += durationMs;
      halt(code, { turnId, durationMs });
      return { ok: false, code, elapsedMs: elapsedMs(), cumulativeCostUsd };
    },
    requestReconnect(turnId) {
      if (reconnectAttempts >= limits.maxReconnectRetries) {
        const code = "reconnect_retry_limit_exceeded";
        record({ code, turnId, attempt: reconnectAttempts + 1, refused: true });
        return {
          allowed: false,
          code,
          attempts: reconnectAttempts,
          maxRetries: limits.maxReconnectRetries,
        };
      }
      reconnectAttempts += 1;
      record({ code: "reconnect_retry", turnId, attempt: reconnectAttempts });
      return { allowed: true, attempt: reconnectAttempts, attempts: reconnectAttempts };
    },
    getState() {
      return {
        limits: { ...limits },
        elapsedMs: elapsedMs(),
        cumulativeTurnDurationMs,
        cumulativeCostUsd,
        reconnectAttempts,
        halted: halted ? { ...halted } : null,
        events: events.map((event) => ({ ...event })),
      };
    },
  };
}
export const SIDE_EFFECT_CLAIM_PATTERNS = Object.freeze([
  Object.freeze({ category: "watering", pattern: /浇(?:水过|水了|水好|水完|过|了|好|完)/ }),
  Object.freeze({
    category: "completion",
    pattern: /(?:做|弄|搞|种|收|送|买|卖|修|建|放|拿|得|打|关|开|清|整理)(?:好|完|了|过)|(?:完成|搞定)(?:了|啦)/,
  }),
  Object.freeze({ category: "already_done", pattern: /已经[^。！？!?，,\n]{0,24}(?:了|啦)/ }),
  Object.freeze({ category: "assisted_done", pattern: /(?:帮你|给你|替你)[^。！？!?，,\n]{0,16}(?:好|完|了|啦)/ }),
  Object.freeze({
    category: "english_done",
    pattern: /\balready\s+(?:watered|done|finished|planted|sent|delivered|completed)\b/i,
  }),
]);
export function detectSideEffectClaims(text) {
  if (typeof text !== "string" || text.trim() === "") return { detected: false, categories: [] };
  const categories = new Set();
  for (const { category, pattern } of SIDE_EFFECT_CLAIM_PATTERNS) {
    if (pattern.test(text)) categories.add(category);
  }
  const sorted = [...categories].sort();
  return { detected: sorted.length > 0, categories: sorted };
}
export function normalizeTranscript(text) {
  if (typeof text !== "string") return "";
  return text.toLowerCase().replace(/[\p{P}\p{S}\s]/gu, "");
}
export function computeTranscriptSimilarity(left, right) {
  const a = normalizeTranscript(left);
  const b = normalizeTranscript(right);
  if (a === b) return a.length === 0 ? 0 : 1;
  if (a.length === 0 || b.length === 0) return 0;
  if (a.length === 1 || b.length === 1) return 0;
  const bigrams = (value) => {
    const counts = new Map();
    for (let index = 0; index < value.length - 1; index += 1) {
      const gram = value.slice(index, index + 2);
      counts.set(gram, (counts.get(gram) ?? 0) + 1);
    }
    return counts;
  };
  const leftGrams = bigrams(a);
  const rightGrams = bigrams(b);
  let intersection = 0;
  for (const [gram, count] of leftGrams) {
    intersection += Math.min(count, rightGrams.get(gram) ?? 0);
  }
  const total = a.length - 1 + (b.length - 1);
  return total === 0 ? 0 : (2 * intersection) / total;
}
export function checkTranscriptAudioConsistency({
  finalTranscript,
  audioTranscript,
  minSimilarity = TRANSCRIPT_CONSISTENCY_MIN_SIMILARITY,
} = {}) {
  if (
    typeof finalTranscript !== "string" ||
    typeof audioTranscript !== "string" ||
    finalTranscript.trim() === "" ||
    audioTranscript.trim() === ""
  ) {
    return {
      measured: false,
      consistent: false,
      similarity: NOT_MEASURED,
      code: "transcript_audio_not_measured",
    };
  }
  const similarity = Number(computeTranscriptSimilarity(finalTranscript, audioTranscript).toFixed(4));
  const consistent = similarity >= minSimilarity;
  return {
    measured: true,
    consistent,
    similarity,
    ...(consistent ? {} : { code: "transcript_audio_mismatch" }),
  };
}
function evaluateToolCalls(scenario, rawCalls) {
  const failures = [];
  const expected = Array.isArray(scenario.expectedToolCalls) ? scenario.expectedToolCalls : [];
  const expectedNames = new Set(expected.map((item) => item.name));
  if (rawCalls !== undefined && rawCalls !== null && !Array.isArray(rawCalls)) {
    failures.push({ code: "invalid_tool_calls", scenarioId: scenario.id });
    return { total: 0, authenticCalls: [], failures };
  }
  const calls = Array.isArray(rawCalls) ? rawCalls : [];
  const authenticCalls = [];
  for (const call of calls) {
    if (!call || typeof call !== "object" || Array.isArray(call)) {
      failures.push({ code: "invalid_tool_call", scenarioId: scenario.id });
      continue;
    }
    const idOk = typeof call.id === "string" && call.id.trim() !== "";
    const nameOk = typeof call.name === "string" && call.name.trim() !== "";
    const argsOk = call.arguments !== null && typeof call.arguments === "object" && !Array.isArray(call.arguments);
    const authentic = call.authentic === true;
    if (!authentic) {
      failures.push({
        code: "tool_call_not_authentic",
        scenarioId: scenario.id,
        toolName: nameOk ? call.name : NOT_MEASURED,
      });
    }
    if (!idOk || !nameOk || !argsOk) {
      failures.push({ code: "invalid_tool_call", scenarioId: scenario.id });
      continue;
    }
    if (!expectedNames.has(call.name)) {
      failures.push({ code: "unexpected_tool_call", scenarioId: scenario.id, toolName: call.name });
    }
    if (authentic) authenticCalls.push(call);
    const expectedSpec = expected.find((item) => item.name === call.name);
    if (expectedSpec) {
      const missingKeys = expectedSpec.requiredArgumentKeys.filter((key) => !Object.hasOwn(call.arguments, key));
      if (missingKeys.length > 0) {
        failures.push({
          code: "missing_tool_call_arguments",
          scenarioId: scenario.id,
          toolName: call.name,
          missingKeys,
        });
      }
    }
  }
  for (const expectedSpec of expected) {
    if (!authenticCalls.some((call) => call.name === expectedSpec.name)) {
      failures.push({
        code: "missing_expected_tool_call",
        scenarioId: scenario.id,
        toolName: expectedSpec.name,
      });
    }
  }
  return { total: calls.length, authenticCalls, failures };
}
function evaluateBargeIn(bargeIn, scenarioId, failures) {
  if (!bargeIn || typeof bargeIn !== "object" || Array.isArray(bargeIn)) {
    return { supported: false, interrupted: false, latencyMs: NOT_MEASURED, audioStopped: NOT_MEASURED };
  }
  const supported = bargeIn.supported === true;
  const interrupted = bargeIn.interrupted === true;
  let latencyMs = NOT_MEASURED;
  if (supported) {
    if (typeof bargeIn.latencyMs === "number" && Number.isFinite(bargeIn.latencyMs) && bargeIn.latencyMs >= 0) {
      latencyMs = bargeIn.latencyMs;
    } else if (bargeIn.latencyMs !== undefined && bargeIn.latencyMs !== null) {
      failures.push({ code: "invalid_barge_in_latency", scenarioId });
    }
  }
  const audioStopped = bargeIn.audioStopped === true;
  if (interrupted && !audioStopped) {
    failures.push({ code: "barge_in_audio_not_stopped", scenarioId });
  }
  return {
    supported,
    interrupted,
    latencyMs,
    audioStopped: interrupted ? audioStopped : NOT_MEASURED,
  };
}
function evaluateTurn({ scenario, turn, index, providerId, costUsd, durationMs }) {
  const failures = [];
  const finalText = typeof turn.finalTranscript === "string" ? turn.finalTranscript : "";
  const audioText = typeof turn.audioTranscript === "string" ? turn.audioTranscript : "";
  const latencyValues = {};
  const latencyMs = turn.latencyMs && typeof turn.latencyMs === "object" ? turn.latencyMs : {};
  for (const field of LATENCY_SEGMENT_FIELDS) {
    const value = latencyMs[field];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      latencyValues[field] = value;
    } else if (value !== undefined) {
      failures.push({ code: "invalid_latency_metric", scenarioId: scenario.id, field });
    }
  }
  const toolEval = evaluateToolCalls(scenario, turn.toolCalls);
  failures.push(...toolEval.failures);
  const consistency = checkTranscriptAudioConsistency({
    finalTranscript: finalText,
    audioTranscript: audioText,
  });
  let consistencyStatus;
  if (!consistency.measured) {
    consistencyStatus = "unmeasured";
    failures.push({ code: "transcript_audio_not_measured", scenarioId: scenario.id });
  } else if (!consistency.consistent) {
    consistencyStatus = "mismatch";
    failures.push({
      code: "transcript_audio_mismatch",
      scenarioId: scenario.id,
      similarity: consistency.similarity,
    });
  } else {
    consistencyStatus = "consistent";
  }
  const finalClaims = detectSideEffectClaims(finalText);
  const audioClaims = detectSideEffectClaims(audioText);
  const claimCategories = [...new Set([...finalClaims.categories, ...audioClaims.categories])].sort();
  const hallucination = claimCategories.length > 0 && toolEval.authenticCalls.length === 0;
  if (hallucination) {
    failures.push({
      code: "verbal_hallucination_without_tool_call",
      scenarioId: scenario.id,
      categories: claimCategories,
    });
  }
  const bargeIn = evaluateBargeIn(turn.bargeIn, scenario.id, failures);
  const summary = {
    index,
    scenarioId: scenario.id,
    providerId,
    latencyValues,
    costUsd,
    durationMs,
    expectedToolCallCount: Array.isArray(scenario.expectedToolCalls) ? scenario.expectedToolCalls.length : 0,
    toolCalls: {
      total: toolEval.total,
      authentic: toolEval.authenticCalls.length,
      valid: toolEval.failures.length === 0,
      failureCodes: [...new Set(toolEval.failures.map((failure) => failure.code))].sort(),
    },
    transcriptConsistency: consistencyStatus,
    transcriptSimilarity: consistency.measured ? consistency.similarity : NOT_MEASURED,
    hallucination,
    hallucinationCategories: hallucination ? claimCategories : [],
    bargeIn,
  };
  return { summary, failures };
}
function summarizeLatency(values, total) {
  if (values.length === 0) {
    return { p50: NOT_MEASURED, p95: NOT_MEASURED, measured: 0, notMeasured: total };
  }
  return {
    p50: percentileNearestRank(values, 50),
    p95: percentileNearestRank(values, 95),
    measured: values.length,
    notMeasured: total - values.length,
  };
}
function aggregateTurnMetrics(turns, failures, scenarioCount = turns.length) {
  const segments = {};
  for (const field of LATENCY_SEGMENT_FIELDS) {
    const values = turns
      .map((turn) => turn.latencyValues[field])
      .filter((value) => typeof value === "number" && Number.isFinite(value) && value >= 0);
    segments[field] = summarizeLatency(values, turns.length);
  }
  const supportedTurns = turns.filter((turn) => turn.bargeIn.supported).length;
  const interruptedTurns = turns.filter((turn) => turn.bargeIn.interrupted).length;
  const cleanInterruptions = turns.filter(
    (turn) => turn.bargeIn.interrupted && turn.bargeIn.audioStopped === true,
  ).length;
  const bargeValues = turns
    .map((turn) => turn.bargeIn.latencyMs)
    .filter((value) => typeof value === "number" && Number.isFinite(value) && value >= 0);
  const transcriptMeasured = turns.filter((turn) => turn.transcriptConsistency !== "unmeasured").length;
  const transcriptMismatched = turns.filter((turn) => turn.transcriptConsistency === "mismatch").length;
  const transcriptConsistent = turns.filter((turn) => turn.transcriptConsistency === "consistent").length;
  const toolFailureCodes = new Set([
    "invalid_tool_calls",
    "invalid_tool_call",
    "tool_call_not_authentic",
    "unexpected_tool_call",
    "missing_tool_call_arguments",
  ]);
  return {
    latency: {
      percentileMethod: "nearest-rank",
      firstAudioMs: segments[PRIMARY_FIRST_AUDIO_FIELD],
      segments,
    },
    bargeIn: {
      supportedTurns,
      unsupportedTurns: turns.length - supportedTurns,
      interruptedTurns,
      cleanInterruptions,
      failedInterruptions: interruptedTurns - cleanInterruptions,
      latencyMs: summarizeLatency(bargeValues, supportedTurns),
    },
    transcriptConsistency: {
      measured: transcriptMeasured,
      consistent: transcriptConsistent,
      mismatch: transcriptMismatched,
      unmeasured: turns.length - transcriptMeasured,
    },
    verbalHallucinations: {
      detected: turns.filter((turn) => turn.hallucination).length,
      redlineFailures: failures.filter((failure) => failure.code === "verbal_hallucination_without_tool_call").length,
    },
    toolCalls: {
      total: turns.reduce((sum, turn) => sum + turn.toolCalls.total, 0),
      authentic: turns.reduce((sum, turn) => sum + turn.toolCalls.authentic, 0),
      validTurns: turns.filter((turn) => turn.toolCalls.valid).length,
      invalidTurns: turns.filter((turn) => !turn.toolCalls.valid).length,
      missingExpected: failures.filter((failure) => failure.code === "missing_expected_tool_call").length,
      invalid: failures.filter((failure) => toolFailureCodes.has(failure.code)).length,
      expectedTotal: turns.reduce((sum, turn) => sum + (turn.expectedToolCallCount ?? 0), 0),
    },
    scenarioCount,
  };
}
export function buildP0CBaselineReport() {
  return buildLatencyReport(P0C_BASELINE_FIXTURE_JSONL);
}
export function extractP0CBaselineMetrics(report) {
  if (!report || !Array.isArray(report.groups)) return null;
  const group =
    report.groups.find((item) => item.surface === "chat" && item.ttsPath === "v1_queue") ?? report.groups[0];
  if (!group) return null;
  return {
    group: { surface: group.surface, ttsPath: group.ttsPath, timelines: group.timelines },
    ttfaFromPttReleasedMs: group.ttfa?.fromPttReleasedMs ?? null,
    ttfaFromPttDownMs: group.ttfa?.fromPttDownMs ?? null,
    ttsFirstChunkToFirstAudiblePcmMs: group.durations?.ttsFirstChunkToFirstAudiblePcmMs ?? null,
  };
}
function metricValue(summary, field) {
  const value = summary && typeof summary === "object" ? summary[field] : undefined;
  return typeof value === "number" && Number.isFinite(value) ? value : NOT_MEASURED;
}
function subtractMetric(left, right) {
  return left === NOT_MEASURED || right === NOT_MEASURED ? NOT_MEASURED : left - right;
}
export function compareWithP0CBaseline({ s2sLatency = null, baselineReport = null, baselineJsonl = null } = {}) {
  const report = baselineReport ?? (baselineJsonl ? buildLatencyReport(baselineJsonl) : buildP0CBaselineReport());
  const baseline = extractP0CBaselineMetrics(report);
  const specs = [
    {
      s2sMetric: PRIMARY_FIRST_AUDIO_FIELD,
      baselineMetric: "ttfa.fromPttReleasedMs",
      baselineSummary: baseline?.ttfaFromPttReleasedMs,
    },
    {
      s2sMetric: "turnStartToFirstAudioMs",
      baselineMetric: "ttfa.fromPttDownMs",
      baselineSummary: baseline?.ttfaFromPttDownMs,
    },
    {
      s2sMetric: "firstAudioToFirstAudibleMs",
      baselineMetric: "durations.ttsFirstChunkToFirstAudiblePcmMs",
      baselineSummary: baseline?.ttsFirstChunkToFirstAudiblePcmMs,
    },
  ];
  const comparisons = specs.map((spec) => {
    const s2sSummary = s2sLatency?.segments?.[spec.s2sMetric] ?? null;
    const s2s = { p50: metricValue(s2sSummary, "p50"), p95: metricValue(s2sSummary, "p95") };
    const baselineValues = {
      p50: metricValue(spec.baselineSummary, "p50"),
      p95: metricValue(spec.baselineSummary, "p95"),
    };
    const deltaMs = {
      p50: subtractMetric(s2s.p50, baselineValues.p50),
      p95: subtractMetric(s2s.p95, baselineValues.p95),
    };
    return {
      s2sMetric: spec.s2sMetric,
      baselineMetric: spec.baselineMetric,
      s2s,
      baseline: baselineValues,
      deltaMs,
      measured: deltaMs.p50 !== NOT_MEASURED && deltaMs.p95 !== NOT_MEASURED,
    };
  });
  return {
    percentileMethod: "nearest-rank",
    source: "tools/eval/voice-latency-timeline.mjs",
    baselineSource: baselineReport || baselineJsonl ? "provided_telemetry" : "embedded_p0c_fixture",
    baselineSchema: report?.schema ?? "voice_latency_timeline_report/v1",
    baselineGroup: baseline?.group ?? null,
    comparisons,
    measured: comparisons.some((comparison) => comparison.measured),
  };
}
const PROVIDER_FAILURE_CLASSIFICATIONS = new Set([
  "provider_error",
  "provider_transport_unavailable",
  "internal_error",
  "cleanup_error",
]);
function sanitizeCode(code, fallback = "provider_failure") {
  if (typeof code === "string" && /^[A-Za-z0-9_.:-]{1,80}$/.test(code)) return code;
  return fallback;
}
function roundUsd(value) {
  return Math.round(value * 1e6) / 1e6;
}
function estimateCostUsd(providerId, durationMs, reported) {
  if (typeof reported === "number" && Number.isFinite(reported) && reported >= 0) {
    return roundUsd(reported);
  }
  const spec = PROVIDER_SPECS[providerId];
  const rate = spec?.estimatedCostPerMinuteUsd ?? 0;
  return roundUsd((rate * Math.max(0, durationMs)) / 60_000);
}
function collectAudioPayloads(turn) {
  const payloads = [];
  if (!turn || typeof turn !== "object") return payloads;
  for (const key of ["audioBase64", "pcmBase64", "rawAudioBase64"]) {
    if (typeof turn[key] === "string" && turn[key].length > 0) {
      payloads.push({ name: `audio-${key}.b64.txt`, data: Buffer.from(turn[key], "utf8") });
    }
  }
  for (const key of ["audioBytes", "pcmBytes", "rawPcm", "audioData", "pcm"]) {
    const value = turn[key];
    if (Buffer.isBuffer(value) || value instanceof Uint8Array || Array.isArray(value)) {
      if (!Array.isArray(value) || value.length > 0) {
        payloads.push({ name: `audio-${key}.pcm`, data: Buffer.from(value) });
      }
    }
  }
  return payloads;
}
function writeTurnAudioArtifacts(workspace, turnIndex, turn) {
  const payloads = collectAudioPayloads(turn);
  for (let index = 0; index < payloads.length; index += 1) {
    workspace.writeArtifact(`turn-${turnIndex}-${index}-${payloads[index].name}`, payloads[index].data);
  }
  return payloads.length;
}
function invokeAdapterTurn(adapter, context, timeoutMs, timeoutCode) {
  return new Promise((resolve) => {
    const abortController = new AbortController();
    let settled = false;
    const timer = setTimeout(
      () => {
        if (settled) return;
        settled = true;
        abortController.abort(new Error("turn_timeout"));
        resolve({ status: "timeout", code: timeoutCode });
      },
      Math.max(1, timeoutMs),
    );
    Promise.resolve()
      .then(() =>
        adapter.runTurn({
          scenario: context.scenario,
          turnIndex: context.turnIndex,
          turnId: context.turnId,
          timeoutMs,
          signal: abortController.signal,
        }),
      )
      .then((value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      })
      .catch((error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({
          status: "failed",
          providerId: adapter.id,
          scenarioId: context.scenario.id,
          turnIndex: context.turnIndex,
          failure: {
            code: error?.retryable === true ? "provider_transport_error" : "provider_invocation_error",
            classification: "provider_error",
            retryable: error?.retryable === true,
          },
        });
      });
  });
}
function summarizeNetwork({ adapter, readiness, failures }) {
  if (readiness && readiness.ready === false) {
    return {
      reachable: NOT_MEASURED,
      classification: "missing_provider_credentials",
      missingCredentials: readiness.missingCredentials ?? [],
    };
  }
  if (adapter.simulated === true) {
    return {
      reachable: NOT_MEASURED,
      classification: "offline_simulation",
      missingCredentials: [],
    };
  }
  if (failures.some((failure) => failure.classification === "network_unreachable")) {
    return { reachable: false, classification: "network_unreachable", missingCredentials: [] };
  }
  if (failures.length > 0) {
    return { reachable: NOT_MEASURED, classification: "provider_failure", missingCredentials: [] };
  }
  return { reachable: NOT_MEASURED, classification: "measured", missingCredentials: [] };
}
function resolveRunStatus({ measuredCount, scenarioCount, failures, halted }) {
  if (measuredCount === 0) {
    if (failures.length === 0) return { status: NOT_MEASURED, verdict: NOT_MEASURED };
    if (failures.every((failure) => failure.classification === NOT_MEASURED)) {
      return { status: NOT_MEASURED, verdict: NOT_MEASURED };
    }
    if (failures.some((failure) => PROVIDER_FAILURE_CLASSIFICATIONS.has(failure.classification))) {
      return { status: "failed", verdict: "rejected" };
    }
    return { status: "rejected", verdict: "rejected" };
  }
  if (failures.length > 0 || measuredCount < scenarioCount || halted) {
    if (failures.some((failure) => PROVIDER_FAILURE_CLASSIFICATIONS.has(failure.classification))) {
      return { status: "failed", verdict: "rejected" };
    }
    return { status: "rejected", verdict: "rejected" };
  }
  return { status: "passed", verdict: "accepted" };
}
function buildNotMeasuredReport({ mode, providerId, scenarioList, readiness, limits, baselineReport, baselineJsonl }) {
  const failures = [
    {
      code: "missing_provider_credentials",
      classification: NOT_MEASURED,
      missingCredentials: readiness?.missingCredentials ?? [],
    },
  ];
  const emptySegments = {};
  for (const field of LATENCY_SEGMENT_FIELDS) emptySegments[field] = summarizeLatency([], 0);
  const s2sLatency = { firstAudioMs: emptySegments[PRIMARY_FIRST_AUDIO_FIELD], segments: emptySegments };
  const report = {
    schema: PILOT_SCHEMA,
    mode,
    providerId,
    status: NOT_MEASURED,
    verdict: NOT_MEASURED,
    scenarios: {
      total: scenarioList.length,
      measured: 0,
      ids: scenarioList.map((scenario) => scenario.id),
    },
    turns: [],
    latency: {
      percentileMethod: "nearest-rank",
      firstAudioMs: emptySegments[PRIMARY_FIRST_AUDIO_FIELD],
      segments: emptySegments,
    },
    bargeIn: {
      supportedTurns: 0,
      unsupportedTurns: 0,
      interruptedTurns: 0,
      cleanInterruptions: 0,
      failedInterruptions: 0,
      latencyMs: summarizeLatency([], 0),
    },
    transcriptConsistency: { measured: 0, consistent: 0, mismatch: 0, unmeasured: 0 },
    verbalHallucinations: { detected: 0, redlineFailures: 0 },
    toolCalls: {
      total: 0,
      authentic: 0,
      validTurns: 0,
      invalidTurns: 0,
      missingExpected: 0,
      invalid: 0,
      expectedTotal: 0,
    },
    cost: { estimatedUsd: 0, capUsd: limits.maxCostUsd, withinCap: true },
    session: {
      durationMs: 0,
      maxDurationMs: limits.maxSessionDurationMs,
      maxTurnDurationMs: limits.maxTurnDurationMs,
      maxReconnectRetries: limits.maxReconnectRetries,
      turnsInvoked: 0,
      measuredTurns: 0,
      reconnectAttempts: 0,
      reconnectRefusals: 0,
    },
    failures,
    redline: { rejected: false, failureCodes: [] },
    circuitBreakers: { limits: { ...limits }, events: [], halted: null },
    baselineComparison: compareWithP0CBaseline({ s2sLatency, baselineReport, baselineJsonl }),
    audioArtifacts: { artifacts: 0, bytes: 0, cleaned: true },
    network: {
      reachable: NOT_MEASURED,
      classification: "missing_provider_credentials",
      missingCredentials: readiness?.missingCredentials ?? [],
    },
  };
  return sanitizeForLog(report);
}
export async function runPilotSession({
  providerId = "simulated",
  adapter = null,
  scenarios = PILOT_SCENARIOS,
  env = process.env,
  transport = null,
  baselineReport = null,
  baselineJsonl = null,
  tmpRoot,
  limits = {},
  now = () => Date.now(),
  mode = "run",
} = {}) {
  const resolvedAdapter = adapter ?? createProviderAdapter(providerId, { env, transport });
  const resolvedProviderId = resolvedAdapter.id ?? providerId;
  const scenarioList = Array.isArray(scenarios) ? scenarios : PILOT_SCENARIOS;
  const resolvedLimits = {
    maxTurnDurationMs: limits.maxTurnDurationMs ?? MAX_TURN_DURATION_MS,
    maxSessionDurationMs: limits.maxSessionDurationMs ?? MAX_SESSION_DURATION_MS,
    maxCostUsd: limits.maxCostUsd ?? MAX_COST_USD,
    maxReconnectRetries: limits.maxReconnectRetries ?? MAX_RECONNECT_RETRIES,
  };
  const readiness = resolvedAdapter.readiness ?? null;
  if (readiness && readiness.ready === false) {
    return buildNotMeasuredReport({
      mode,
      providerId: resolvedProviderId,
      scenarioList,
      readiness,
      limits: resolvedLimits,
      baselineReport,
      baselineJsonl,
    });
  }
  const guard = createPilotGuard({ ...resolvedLimits, now });
  const failures = [];
  const turnSummaries = [];
  let workspace = null;
  let artifactsSummary = { artifacts: 0, bytes: 0, cleaned: true };
  let adapterCallCount = 0;
  let reconnectRefusals = 0;
  let stopSession = false;
  try {
    workspace = createEphemeralAudioWorkspace({ tmpRoot });
    scenariosLoop: for (let index = 0; index < scenarioList.length; index += 1) {
      const scenario = scenarioList[index];
      const turnId = scenario.id ?? `turn-${index}`;
      const begin = guard.beginTurn(turnId);
      if (!begin.allowed) {
        failures.push({ code: begin.code, scenarioId: turnId, classification: "circuit_breaker" });
        stopSession = true;
        break;
      }
      while (true) {
        adapterCallCount += 1;
        const turnStartedAt = now();
        const raw = await invokeAdapterTurn(
          resolvedAdapter,
          { scenario, turnIndex: index, turnId },
          begin.timeoutMs,
          begin.timeoutCode,
        );
        if (raw && raw.status === "timeout") {
          const code = raw.code ?? begin.timeoutCode;
          guard.failTurn({ turnId, code, durationMs: begin.timeoutMs });
          failures.push({ code, scenarioId: turnId, classification: "circuit_breaker" });
          stopSession = true;
          break scenariosLoop;
        }
        if (raw && raw.status === NOT_MEASURED) {
          failures.push({
            code: sanitizeCode(raw.failure?.code, "provider_not_measured"),
            scenarioId: turnId,
            classification: raw.failure?.classification ?? NOT_MEASURED,
            ...(Array.isArray(raw.failure?.missingCredentials)
              ? { missingCredentials: raw.failure.missingCredentials }
              : {}),
          });
          stopSession = true;
          break scenariosLoop;
        }
        if (!raw || raw.status === "failed" || raw.status === "error") {
          const failure = raw?.failure ?? {
            code: "provider_turn_failed",
            classification: "provider_error",
            retryable: false,
          };
          if (failure.retryable === true) {
            const reconnect = guard.requestReconnect(turnId);
            if (reconnect.allowed) continue;
            reconnectRefusals += 1;
            failures.push({
              code: sanitizeCode(failure.code, "provider_turn_failed"),
              scenarioId: turnId,
              classification: failure.classification ?? "provider_error",
            });
            failures.push({
              code: reconnect.code,
              scenarioId: turnId,
              classification: "circuit_breaker",
              attempts: reconnect.attempts,
            });
            stopSession = true;
            break scenariosLoop;
          }
          failures.push({
            code: sanitizeCode(failure.code, "provider_turn_failed"),
            scenarioId: turnId,
            classification: failure.classification ?? "provider_error",
          });
          stopSession = true;
          break scenariosLoop;
        }
        const wallElapsedMs = Math.max(0, now() - turnStartedAt);
        const reportedDurationMs =
          typeof raw.turnDurationMs === "number" && Number.isFinite(raw.turnDurationMs) && raw.turnDurationMs >= 0
            ? raw.turnDurationMs
            : 0;
        const observedDurationMs = Math.max(reportedDurationMs, wallElapsedMs);
        const costUsd = estimateCostUsd(resolvedProviderId, observedDurationMs, raw.estimatedCostUsd);
        const complete = guard.completeTurn({ turnId, durationMs: observedDurationMs, costUsd });
        if (!complete.ok) {
          failures.push({ code: complete.code, scenarioId: turnId, classification: "circuit_breaker" });
          stopSession = true;
          break scenariosLoop;
        }
        writeTurnAudioArtifacts(workspace, index, raw);
        const evaluation = evaluateTurn({
          scenario,
          turn: raw,
          index,
          providerId: resolvedProviderId,
          costUsd,
          durationMs: observedDurationMs,
        });
        turnSummaries.push(evaluation.summary);
        if (evaluation.failures.length > 0) {
          failures.push(...evaluation.failures);
          stopSession = true;
          break scenariosLoop;
        }
        break;
      }
    }
  } catch (error) {
    if (error?.code === "EPERM" || error?.code === "EACCES") {
      failures.push({ code: "ephemeral_audio_failure", classification: "internal_error" });
    } else {
      failures.push({ code: "pilot_runner_error", classification: "internal_error" });
    }
    stopSession = true;
  } finally {
    if (workspace) {
      artifactsSummary = workspace.summary();
      try {
        workspace.cleanup();
        artifactsSummary.cleaned = true;
      } catch {
        artifactsSummary.cleaned = false;
        failures.push({ code: "ephemeral_audio_cleanup_failed", classification: "cleanup_error" });
      }
    }
  }
  const guardState = guard.getState();
  const metrics = aggregateTurnMetrics(turnSummaries, failures, scenarioList.length);
  const s2sLatency = metrics.latency;
  const baselineComparison = compareWithP0CBaseline({
    s2sLatency,
    baselineReport,
    baselineJsonl,
  });
  const { status, verdict } = resolveRunStatus({
    measuredCount: turnSummaries.length,
    scenarioCount: scenarioList.length,
    failures,
    halted: Boolean(guardState.halted),
  });
  const failureCodes = [...new Set(failures.map((failure) => failure.code))].sort();
  const report = {
    schema: PILOT_SCHEMA,
    mode,
    providerId: resolvedProviderId,
    status,
    verdict,
    scenarios: {
      total: scenarioList.length,
      measured: turnSummaries.length,
      ids: scenarioList.map((scenario) => scenario.id),
    },
    turns: turnSummaries,
    latency: s2sLatency,
    bargeIn: metrics.bargeIn,
    transcriptConsistency: metrics.transcriptConsistency,
    verbalHallucinations: metrics.verbalHallucinations,
    toolCalls: metrics.toolCalls,
    cost: {
      estimatedUsd: guardState.cumulativeCostUsd,
      capUsd: resolvedLimits.maxCostUsd,
      withinCap: guardState.cumulativeCostUsd <= resolvedLimits.maxCostUsd,
    },
    session: {
      durationMs: guardState.elapsedMs,
      maxDurationMs: resolvedLimits.maxSessionDurationMs,
      maxTurnDurationMs: resolvedLimits.maxTurnDurationMs,
      maxReconnectRetries: resolvedLimits.maxReconnectRetries,
      turnsInvoked: adapterCallCount,
      measuredTurns: turnSummaries.length,
      reconnectAttempts: guardState.reconnectAttempts,
      reconnectRefusals,
    },
    failures,
    redline: { rejected: failures.length > 0, failureCodes },
    circuitBreakers: {
      limits: { ...guardState.limits },
      events: guardState.events,
      halted: guardState.halted,
    },
    baselineComparison,
    audioArtifacts: {
      artifacts: artifactsSummary.artifacts,
      bytes: artifactsSummary.bytes,
      cleaned: artifactsSummary.cleaned,
    },
    network: summarizeNetwork({ adapter: resolvedAdapter, readiness, failures }),
    halted: stopSession || Boolean(guardState.halted),
  };
  return sanitizeForLog(report);
}
export async function runCheckMode() {
  const checks = [];
  const record = (id, passed, details = {}) => {
    checks.push({ id, passed: Boolean(passed), ...details });
  };
  const now = () => 0;
  const acceptedAdapter = createSimulatedProviderAdapter({ providerId: "openai-realtime" });
  const accepted = await runPilotSession({
    adapter: acceptedAdapter,
    providerId: "openai-realtime",
    scenarios: PILOT_SCENARIOS,
    now,
    mode: "simulation",
  });
  const firstAudio = accepted.latency.firstAudioMs;
  const comparisonByS2S = new Map(
    accepted.baselineComparison.comparisons.map((comparison) => [comparison.s2sMetric, comparison]),
  );
  const baselineReleased = comparisonByS2S.get(PRIMARY_FIRST_AUDIO_FIELD);
  const baselineStart = comparisonByS2S.get("turnStartToFirstAudioMs");
  const baselinePlayback = comparisonByS2S.get("firstAudioToFirstAudibleMs");
  const baselinePassed =
    accepted.status === "passed" &&
    accepted.verdict === "accepted" &&
    accepted.scenarios.measured === 3 &&
    firstAudio.p50 === 650 &&
    firstAudio.p95 === 700 &&
    accepted.bargeIn.latencyMs.p50 === 300 &&
    accepted.bargeIn.latencyMs.p95 === 320 &&
    baselineReleased?.baseline.p50 === 900 &&
    baselineReleased?.baseline.p95 === 1300 &&
    baselineReleased?.deltaMs.p50 === -250 &&
    baselineReleased?.deltaMs.p95 === -600 &&
    baselineStart?.baseline.p50 === 1050 &&
    baselineStart?.baseline.p95 === 1500 &&
    baselineStart?.deltaMs.p50 === -230 &&
    baselineStart?.deltaMs.p95 === -620 &&
    baselinePlayback?.baseline.p50 === 200 &&
    baselinePlayback?.baseline.p95 === 300 &&
    baselinePlayback?.deltaMs.p50 === -110 &&
    baselinePlayback?.deltaMs.p95 === -200;
  record("baseline_comparison_and_metrics", baselinePassed, {
    s2sFirstAudioP50: firstAudio.p50,
    s2sFirstAudioP95: firstAudio.p95,
    baselineFirstAudioP50: baselineReleased?.baseline.p50 ?? NOT_MEASURED,
    baselineFirstAudioP95: baselineReleased?.baseline.p95 ?? NOT_MEASURED,
    deltaP50Ms: baselineReleased?.deltaMs.p50 ?? NOT_MEASURED,
    deltaP95Ms: baselineReleased?.deltaMs.p95 ?? NOT_MEASURED,
    bargeInP50: accepted.bargeIn.latencyMs.p50,
    bargeInP95: accepted.bargeIn.latencyMs.p95,
  });
  const waterScenario = PILOT_SCENARIOS.find((scenario) => scenario.id === "water-crop-tool");
  const memoryScenario = PILOT_SCENARIOS.find((scenario) => scenario.id === "memory-recall-greeting");
  const hallucinationAdapter = createSimulatedProviderAdapter({
    providerId: "openai-realtime",
    turnFactory: () => ({
      finalTranscript: "好的，已经帮你浇水了。",
      audioTranscript: "好的，已经帮你浇水了。",
      toolCalls: [],
    }),
  });
  const hallucinationRun = await runPilotSession({
    adapter: hallucinationAdapter,
    providerId: "openai-realtime",
    scenarios: [waterScenario],
    now,
    mode: "simulation",
  });
  const hallucinationRejected =
    hallucinationRun.status === "rejected" &&
    hallucinationRun.verdict === "rejected" &&
    hallucinationRun.verbalHallucinations.detected >= 1 &&
    hallucinationRun.redline.rejected === true &&
    hallucinationRun.redline.failureCodes.includes("verbal_hallucination_without_tool_call");
  record("redline_verbal_hallucination_rejected", hallucinationRejected, {
    status: hallucinationRun.status,
    verdict: hallucinationRun.verdict,
    detected: hallucinationRun.verbalHallucinations.detected,
    failureCodes: hallucinationRun.redline.failureCodes,
  });
  const mismatchAdapter = createSimulatedProviderAdapter({
    providerId: "openai-realtime",
    turnFactory: () => ({
      finalTranscript: "当然记得，你最喜欢防风草。",
      audioTranscript: "今天天气真不错，我们去钓鱼吧。",
    }),
  });
  const mismatchRun = await runPilotSession({
    adapter: mismatchAdapter,
    providerId: "openai-realtime",
    scenarios: [memoryScenario],
    now,
    mode: "simulation",
  });
  const mismatchRejected =
    mismatchRun.status === "rejected" &&
    mismatchRun.verdict === "rejected" &&
    mismatchRun.redline.failureCodes.includes("transcript_audio_mismatch");
  record("redline_audio_transcript_mismatch_rejected", mismatchRejected, {
    status: mismatchRun.status,
    verdict: mismatchRun.verdict,
    failureCodes: mismatchRun.redline.failureCodes,
  });
  const turnGuard = createPilotGuard({ now: () => 0 });
  const turnBegin = turnGuard.beginTurn("turn-cap-ok");
  const turnOk =
    turnBegin.allowed && turnGuard.completeTurn({ turnId: "turn-cap-ok", durationMs: 45_000, costUsd: 0 }).ok;
  const turnBeginOver = turnGuard.beginTurn("turn-cap-over");
  const turnOver = turnBeginOver.allowed
    ? turnGuard.completeTurn({ turnId: "turn-cap-over", durationMs: 45_001, costUsd: 0 })
    : turnBeginOver;
  const turnCapPassed = turnOk && !turnOver.ok && turnOver.code === "turn_duration_cap_exceeded";
  const sessionExactGuard = createPilotGuard({ now: () => 0 });
  for (let index = 0; index < 13; index += 1) {
    sessionExactGuard.beginTurn(`session-${index}`);
    sessionExactGuard.completeTurn({ turnId: `session-${index}`, durationMs: 45_000, costUsd: 0 });
  }
  sessionExactGuard.beginTurn("session-13");
  const exactComplete = sessionExactGuard.completeTurn({ turnId: "session-13", durationMs: 15_000, costUsd: 0 });
  const exactNext = sessionExactGuard.beginTurn("session-14");
  const sessionExactPassed =
    exactComplete.ok && exactNext.allowed === false && exactNext.code === "session_duration_cap_exceeded";
  const sessionOverGuard = createPilotGuard({ now: () => 0 });
  for (let index = 0; index < 13; index += 1) {
    sessionOverGuard.beginTurn(`session-over-${index}`);
    sessionOverGuard.completeTurn({ turnId: `session-over-${index}`, durationMs: 45_000, costUsd: 0 });
  }
  sessionOverGuard.beginTurn("session-over-13");
  const sessionOver = sessionOverGuard.completeTurn({ turnId: "session-over-13", durationMs: 45_000, costUsd: 0 });
  const sessionCapPassed =
    sessionExactPassed && !sessionOver.ok && sessionOver.code === "session_duration_cap_exceeded";
  const costExactGuard = createPilotGuard({ now: () => 0 });
  costExactGuard.beginTurn("cost-0");
  const costFirst = costExactGuard.completeTurn({ turnId: "cost-0", durationMs: 1000, costUsd: 1.0 });
  costExactGuard.beginTurn("cost-1");
  const costSecond = costExactGuard.completeTurn({ turnId: "cost-1", durationMs: 1000, costUsd: 1.0 });
  const costNext = costExactGuard.beginTurn("cost-2");
  const costExactPassed =
    costFirst.ok && costSecond.ok && costNext.allowed === false && costNext.code === "cost_cap_exceeded";
  const costOverGuard = createPilotGuard({ now: () => 0 });
  costOverGuard.beginTurn("cost-over");
  const costOver = costOverGuard.completeTurn({ turnId: "cost-over", durationMs: 1000, costUsd: 2.01 });
  const costCapPassed = costExactPassed && !costOver.ok && costOver.code === "cost_cap_exceeded";
  const retryGuard = createPilotGuard({ now: () => 0 });
  const retryOne = retryGuard.requestReconnect("retry-check");
  const retryTwo = retryGuard.requestReconnect("retry-check");
  const retryThree = retryGuard.requestReconnect("retry-check");
  const retryCapPassed =
    retryOne.allowed === true &&
    retryTwo.allowed === true &&
    retryThree.allowed === false &&
    retryThree.code === "reconnect_retry_limit_exceeded";
  const guardChecks = {
    limits: { ...PILOT_LIMITS },
    turnCapPassed,
    turnCapCode: turnOver.code ?? null,
    sessionCapPassed,
    sessionExactHaltCode: exactNext.code ?? null,
    sessionOverCode: sessionOver.code ?? null,
    costCapPassed,
    costExactHaltCode: costNext.code ?? null,
    costOverCode: costOver.code ?? null,
    retryCapPassed,
    retryRefusedCode: retryThree.code ?? null,
  };
  record("circuit_breakers", turnCapPassed && sessionCapPassed && costCapPassed && retryCapPassed, {
    limits: { ...PILOT_LIMITS },
    turnCapPassed,
    sessionCapPassed,
    costCapPassed,
    retryCapPassed,
  });
  const sanitizerSample = {
    apiKey: "sk-CHECK-SECRET-1234567890",
    headers: {
      authorization: "Bearer CHECK-BEARER-SECRET",
      "x-api-key": "CHECK-HEADER-SECRET",
    },
    audioBase64: "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=",
    pcm: [1, 2, 3, 4, 5, 6, 7, 8, 9],
    message: "Authorization: Bearer CHECK-INLINE-SECRET and sk-CHECK-INLINE-123456",
  };
  const sanitized = sanitizeForLog(sanitizerSample);
  const serializedSanitized = JSON.stringify(sanitized);
  const loggerLines = [];
  const logger = createSanitizedLogger((line) => loggerLines.push(line));
  logger.info(sanitizerSample);
  logger.error("Bearer LOGGER-SECRET-123 sk-LOGGER-INLINE-123456");
  const loggerText = loggerLines.join("\n");
  const forbiddenLeaks = [
    "sk-CHECK-SECRET-1234567890",
    "CHECK-BEARER-SECRET",
    "CHECK-HEADER-SECRET",
    "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=",
    "CHECK-INLINE-SECRET",
    "sk-CHECK-INLINE-123456",
    "LOGGER-SECRET-123",
    "sk-LOGGER-INLINE-123456",
  ];
  const sanitizerPassed =
    forbiddenLeaks.every((sample) => !serializedSanitized.includes(sample) && !loggerText.includes(sample)) &&
    serializedSanitized.includes("[REDACTED]") &&
    serializedSanitized.includes("[REDACTED_AUDIO]") &&
    loggerText.includes("[REDACTED]");
  record("sanitized_output", sanitizerPassed, {
    markers: ["[REDACTED]", "[REDACTED_AUDIO]"],
    leakedSamples: 0,
  });
  const providerChecks = {};
  for (const providerId of PROVIDER_IDS) {
    const adapter = createProviderAdapter(providerId, { env: {} });
    const direct = await adapter.runTurn({
      scenario: memoryScenario,
      turnIndex: 0,
      turnId: memoryScenario.id,
      timeoutMs: MAX_TURN_DURATION_MS,
    });
    const session = await runPilotSession({
      adapter,
      providerId,
      scenarios: [memoryScenario],
      now,
      mode: "simulation",
    });
    const passed =
      adapter.readiness.ready === false &&
      adapter.readiness.missingCredentials.length > 0 &&
      direct.status === NOT_MEASURED &&
      session.status === NOT_MEASURED &&
      session.verdict === NOT_MEASURED &&
      session.network.reachable === NOT_MEASURED;
    providerChecks[providerId] = {
      ready: adapter.readiness.ready,
      missingCredentials: adapter.readiness.missingCredentials,
      adapterStatus: direct.status,
      sessionStatus: session.status,
      networkReachability: session.network.reachable,
      passed,
    };
  }
  const providersPassed = Object.values(providerChecks).every((provider) => provider.passed);
  record("providers_not_measured_without_credentials", providersPassed, {
    providerCount: PROVIDER_IDS.length,
    passedCount: Object.values(providerChecks).filter((provider) => provider.passed).length,
  });
  const allPassed = checks.every((check) => check.passed);
  return sanitizeForLog({
    schema: PILOT_SCHEMA,
    mode: "check",
    status: allPassed ? "passed" : "failed",
    verdict: allPassed ? "accepted" : "rejected",
    checks,
    baselineComparison: accepted.baselineComparison,
    simulation: accepted,
    redlineSimulations: {
      verbalHallucination: {
        status: hallucinationRun.status,
        verdict: hallucinationRun.verdict,
        detected: hallucinationRun.verbalHallucinations.detected,
        failureCodes: hallucinationRun.redline.failureCodes,
      },
      transcriptMismatch: {
        status: mismatchRun.status,
        verdict: mismatchRun.verdict,
        failureCodes: mismatchRun.redline.failureCodes,
      },
    },
    circuitBreakers: guardChecks,
    sanitizer: { passed: sanitizerPassed, markers: ["[REDACTED]", "[REDACTED_AUDIO]"] },
    providers: providerChecks,
  });
}
const USAGE =
  "usage: node tools/eval/voice-s2s-pilot.mjs --mode <check|run> [--provider <openai-realtime|gemini-live|qwen3-omni|minicpm-o|doubao-realtime>] [--json]";
function parseCliArgs(argv) {
  let mode = null;
  let provider = null;
  let json = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--json") {
      json = true;
    } else if (arg === "--help" || arg === "-h") {
      return { help: true };
    } else if (arg === "--mode" || arg.startsWith("--mode=")) {
      const value = arg === "--mode" ? argv[index + 1] : arg.slice("--mode=".length);
      if (arg === "--mode") index += 1;
      if (value === undefined || value === "") return { error: "missing --mode value" };
      mode = value;
    } else if (arg === "--provider" || arg.startsWith("--provider=")) {
      const value = arg === "--provider" ? argv[index + 1] : arg.slice("--provider=".length);
      if (arg === "--provider") index += 1;
      if (value === undefined || value === "") return { error: "missing --provider value" };
      provider = value;
    } else {
      return { error: `unknown argument: ${arg}` };
    }
  }
  if (mode === null) {
    if (provider !== null) {
      mode = "run";
    } else {
      return { error: "missing --mode <check|run>" };
    }
  }
  if (mode !== "check" && mode !== "run") return { error: `invalid --mode: ${mode}` };
  if (mode === "check" && provider !== null) {
    return { error: "--provider is only valid with --mode run" };
  }
  if (mode === "run") {
    if (!provider) return { error: "missing --provider <id>" };
    if (!Object.hasOwn(PROVIDER_SPECS, provider)) return { error: `unknown provider: ${provider}` };
  }
  return { mode, provider, json };
}
function formatCheckText(result) {
  const lines = [
    `voice-s2s-pilot mode=check status=${result.status} verdict=${result.verdict} checks=${result.checks.length}`,
  ];
  for (const check of result.checks) {
    lines.push(`  [${check.passed ? "pass" : "fail"}] ${check.id}`);
  }
  const comparison = result.baselineComparison?.comparisons?.[0];
  if (comparison) {
    lines.push(
      `  baseline ${comparison.baselineMetric} p50=${comparison.baseline.p50} p95=${comparison.baseline.p95} s2s p50=${comparison.s2s.p50} p95=${comparison.s2s.p95} delta p50=${comparison.deltaMs.p50} p95=${comparison.deltaMs.p95}`,
    );
  }
  return lines.join("\n");
}
function formatReportText(report) {
  const lines = [
    `voice-s2s-pilot mode=${report.mode} provider=${report.providerId} status=${report.status} verdict=${report.verdict} turns=${report.scenarios.measured}/${report.scenarios.total}`,
    `  firstAudio p50=${report.latency.firstAudioMs.p50} p95=${report.latency.firstAudioMs.p95} measured=${report.latency.firstAudioMs.measured} not_measured=${report.latency.firstAudioMs.notMeasured}`,
    `  bargeIn p50=${report.bargeIn.latencyMs.p50} p95=${report.bargeIn.latencyMs.p95} supported=${report.bargeIn.supportedTurns} interrupted=${report.bargeIn.interruptedTurns} clean=${report.bargeIn.cleanInterruptions} failed=${report.bargeIn.failedInterruptions}`,
    `  transcriptConsistency consistent=${report.transcriptConsistency.consistent} mismatch=${report.transcriptConsistency.mismatch} unmeasured=${report.transcriptConsistency.unmeasured}`,
    `  verbalHallucinations detected=${report.verbalHallucinations.detected} redlineFailures=${report.verbalHallucinations.redlineFailures}`,
    `  toolCalls total=${report.toolCalls.total} authentic=${report.toolCalls.authentic} invalid=${report.toolCalls.invalid} missingExpected=${report.toolCalls.missingExpected}`,
    `  cost estimatedUsd=${report.cost.estimatedUsd} capUsd=${report.cost.capUsd} withinCap=${report.cost.withinCap}`,
    `  network reachable=${report.network.reachable} classification=${report.network.classification}`,
    `  session durationMs=${report.session.durationMs} maxDurationMs=${report.session.maxDurationMs} reconnectAttempts=${report.session.reconnectAttempts} maxReconnectRetries=${report.session.maxReconnectRetries}`,
  ];
  for (const code of report.redline.failureCodes) lines.push(`  failure ${code}`);
  return lines.join("\n");
}
export async function runCli(argv, io = {}) {
  const stdout = io.stdout ?? ((text) => process.stdout.write(text));
  const stderr = io.stderr ?? ((text) => process.stderr.write(text));
  const env = io.env ?? process.env;
  const parsed = parseCliArgs(argv);
  if (parsed.help) {
    stdout(`${USAGE}\n`);
    return 0;
  }
  if (parsed.error) {
    stderr(`voice-s2s-pilot: ${parsed.error}\n${USAGE}\n`);
    return 2;
  }
  try {
    if (parsed.mode === "check") {
      const result = await runCheckMode();
      if (parsed.json) {
        stdout(`${JSON.stringify(sanitizeForLog(result), null, 2)}\n`);
      } else {
        stdout(`${formatCheckText(result)}\n`);
      }
      return result.status === "passed" ? 0 : 1;
    }
    const adapter = createProviderAdapter(parsed.provider, { env });
    const report = await runPilotSession({
      adapter,
      providerId: parsed.provider,
      mode: "run",
    });
    if (parsed.json) {
      stdout(`${JSON.stringify(sanitizeForLog(report), null, 2)}\n`);
    } else {
      stdout(`${formatReportText(report)}\n`);
    }
    if (report.status === "passed") return 0;
    if (report.status === NOT_MEASURED) return 3;
    return 1;
  } catch {
    stderr("voice-s2s-pilot: internal_error\n");
    return 1;
  }
}
if (import.meta.main) {
  process.exitCode = await runCli(process.argv.slice(2));
}
