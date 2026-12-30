import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { hostDiagnosticErrorFields, recordHostDiagnostic } from "../bootstrap/wire/desktop-diagnostic-log.internal.js";
import { atomicWriteFile, withPathLock } from "../path-lock.js";
import { readStrictJsonFile } from "../strict-json-reader.js";
import type {
  TavernVoiceProviderProbeV1,
  TavernVoiceProviderStateV1,
  TavernVoiceProviderSttV1,
  TavernVoiceProviderTestCommandV1,
  TavernVoiceProviderTtsV1,
  TavernVoiceProviderUpdateCommandV1,
} from "../tavern/browser-contract/index.js";
import { VOICE_PROVIDER_STT_MODES, type VoiceProviderSttMode } from "./voice-provider-stt-modes.generated.js";
import { VOICE_PROVIDER_TTS_MODES, type VoiceProviderTtsMode } from "./voice-provider-tts-modes.generated.js";

const SCHEMA_VERSION = 1;
const VOICE_PROVIDERS_FILE = "settings/voice-providers.json";
const VOICE_PROVIDER_KEYS_FILE = "settings/voice-provider-keys.json";
const DEFAULT_LOCALE = "auto";
const MAX_API_KEY_LENGTH = 4096;
const MAX_ENDPOINT_LENGTH = 512;
const MAX_MODEL_LENGTH = 128;
const MAX_VOICE_LENGTH = 128;
const DEFAULT_PROBE_TIMEOUT_MS = 10_000; // policy-anchor: contracts/policy-bounds.v1.json DEFAULT_PROBE_TIMEOUT_MS=10000
const LOCALE_PATTERN = /^(?:auto|[A-Za-z]{2,8}(?:-[A-Za-z0-9]{2,16}){0,3})$/;

export function voiceProvidersPath(runtimeRoot: string): string {
  return join(runtimeRoot, VOICE_PROVIDERS_FILE);
}

export function voiceProviderKeysPath(runtimeRoot: string): string {
  return join(runtimeRoot, VOICE_PROVIDER_KEYS_FILE);
}

export type VoiceProviderTarget = "tts" | "stt";
export type VoiceProviderTtsRecord = TavernVoiceProviderTtsV1;
export type VoiceProviderSttRecord = TavernVoiceProviderSttV1;
export type VoiceProviderState = TavernVoiceProviderStateV1;
export type VoiceProviderProbeResult = TavernVoiceProviderProbeV1;
export type VoiceProviderProbeOutcome = VoiceProviderProbeResult["outcome"];
export type VoiceProviderUpdateCommand = TavernVoiceProviderUpdateCommandV1;
export type VoiceProviderTestCommand = TavernVoiceProviderTestCommandV1;

type StoredTtsRecord = Readonly<{
  mode: VoiceProviderTtsMode;
  baseUrl: string;
  model: string;
  voice: string;
  locale: string;
  allowLoopbackHttp: boolean;
}>;

type StoredSttRecord = Readonly<{
  mode: VoiceProviderSttMode;
  baseUrl: string;
  model: string;
  locale: string;
  allowLoopbackHttp: boolean;
}>;

type StoredDocument = Readonly<{
  schemaVersion: typeof SCHEMA_VERSION;
  revision: number;
  tts: StoredTtsRecord;
  stt: StoredSttRecord;
}>;

type StoredKeys = Readonly<{ tts?: string; stt?: string }>;

export class VoiceProviderRevisionConflict extends Error {
  constructor() {
    super("voice_provider_revision_conflict");
  }
}

export class VoiceProviderInputError extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

export type VoiceProviderStoreOptions = Readonly<{
  transport?: typeof fetch;
  timeoutMs?: number;
}>;

export type VoiceProviderService = Readonly<{
  read(): Promise<VoiceProviderState>;
  update(command: VoiceProviderUpdateCommand): Promise<VoiceProviderState>;
  test(command: VoiceProviderTestCommand): Promise<VoiceProviderProbeResult>;
  close(): Promise<void>;
}>;

const DEFAULT_TTS: StoredTtsRecord = Object.freeze({
  mode: "builtin_mimo",
  baseUrl: "",
  model: "",
  voice: "",
  locale: DEFAULT_LOCALE,
  allowLoopbackHttp: false,
});

const DEFAULT_STT: StoredSttRecord = Object.freeze({
  mode: "builtin_groq",
  baseUrl: "",
  model: "",
  locale: DEFAULT_LOCALE,
  allowLoopbackHttp: false,
});

const DEFAULT_DOCUMENT: StoredDocument = Object.freeze({
  schemaVersion: SCHEMA_VERSION,
  revision: 0,
  tts: DEFAULT_TTS,
  stt: DEFAULT_STT,
});

export function createVoiceProviderService(
  runtimeRoot: string,
  options?: VoiceProviderStoreOptions,
): VoiceProviderService {
  return new VoiceProviderStore(runtimeRoot, options);
}

export class VoiceProviderStore implements VoiceProviderService {
  private readonly transport: typeof fetch;
  private readonly timeoutMs: number;

  constructor(
    private readonly runtimeRoot: string,
    options: VoiceProviderStoreOptions = {},
  ) {
    this.transport = options.transport ?? fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  }

  private get providersPath(): string {
    return voiceProvidersPath(this.runtimeRoot);
  }

  private get keysPath(): string {
    return voiceProviderKeysPath(this.runtimeRoot);
  }

  async read(): Promise<VoiceProviderState> {
    const [document, keys] = await Promise.all([this.loadDocument(), this.loadKeys()]);
    return projectState(document, keys);
  }

  async update(command: VoiceProviderUpdateCommand): Promise<VoiceProviderState> {
    if (!record(command) || !isRevision(command.expectedRevision))
      throw new VoiceProviderInputError("invalid_voice_provider_update");
    const ttsUpdate = command.tts;
    const sttUpdate = command.stt;
    if (ttsUpdate !== undefined && !isTtsUpdateShape(ttsUpdate))
      throw new VoiceProviderInputError("invalid_voice_provider_update");
    if (sttUpdate !== undefined && !isSttUpdateShape(sttUpdate))
      throw new VoiceProviderInputError("invalid_voice_provider_update");
    return await withPathLock(this.providersPath, async () => {
      const current = await this.loadDocument();
      if (current.revision !== command.expectedRevision) throw new VoiceProviderRevisionConflict();
      const keys = await this.loadKeys();
      const nextTts = mergeTts(current.tts, ttsUpdate, keys);
      const nextStt = mergeStt(current.stt, sttUpdate, keys);
      const nextKeys = resolveNextKeys(keys, ttsUpdate, sttUpdate);
      const next: StoredDocument = Object.freeze({
        schemaVersion: SCHEMA_VERSION,
        revision: current.revision + 1,
        tts: nextTts,
        stt: nextStt,
      });
      const documentSnapshot = await snapshotFile(this.providersPath);
      const keysSnapshot = await snapshotFile(this.keysPath);
      let documentWritten = false;
      try {
        await atomicWriteFile(this.providersPath, serializeDocument(next));
        documentWritten = true;
        const readBack = await this.loadDocument();
        if (JSON.stringify(readBack) !== JSON.stringify(next)) throw new Error("voice_provider_readback_mismatch");
        if (!sameKeys(keys, nextKeys)) {
          await atomicWriteFile(this.keysPath, JSON.stringify(nextKeys));
        }
        return projectState(readBack, nextKeys);
      } catch (error) {
        if (documentWritten) {
          await restoreFile(this.providersPath, documentSnapshot).catch(() => undefined);
          await restoreFile(this.keysPath, keysSnapshot).catch(() => undefined);
        }
        throw error;
      }
    });
  }

  async test(command: VoiceProviderTestCommand): Promise<VoiceProviderProbeResult> {
    if (!record(command) || !isRevision(command.expectedRevision) || !isTarget(command.target))
      throw new VoiceProviderInputError("invalid_voice_provider_update");
    const [document, keys] = await Promise.all([this.loadDocument(), this.loadKeys()]);
    if (document.revision !== command.expectedRevision) throw new VoiceProviderRevisionConflict();
    const target = command.target;
    const baseUrl = target === "tts" ? document.tts.baseUrl : document.stt.baseUrl;
    const allowLoopbackHttp = target === "tts" ? document.tts.allowLoopbackHttp : document.stt.allowLoopbackHttp;
    const apiKey = target === "tts" ? keys.tts : keys.stt;
    const normalized = baseUrl.length === 0 ? null : normalizeVoiceProviderBaseUrl(baseUrl, allowLoopbackHttp);
    if (normalized === null) return Object.freeze({ outcome: "invalid_endpoint", target });
    return await this.probe(target, normalized, apiKey);
  }

  async close(): Promise<void> {
    await Promise.resolve();
  }

  private async probe(
    target: VoiceProviderTarget,
    baseUrl: string,
    apiKey: string | undefined,
  ): Promise<VoiceProviderProbeResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.transport(`${baseUrl}/models`, {
        method: "GET",
        redirect: "error",
        signal: controller.signal,
        headers: {
          accept: "application/json",
          ...(apiKey === undefined || apiKey.length === 0 ? {} : { authorization: `Bearer ${apiKey}` }),
        },
      });
      await response.body?.cancel().catch(() => undefined);
      const outcome = probeOutcomeForStatus(response.status);
      return Object.freeze({ outcome, target });
    } catch (error) {
      if (isAbort(error)) return Object.freeze({ outcome: "timeout", target });
      return Object.freeze({ outcome: "unreachable", target });
    } finally {
      clearTimeout(timer);
    }
  }

  private async loadDocument(): Promise<StoredDocument> {
    try {
      return validateDocument(await readStrictJsonFile(this.providersPath));
    } catch (error) {
      if (isNotFound(error)) return DEFAULT_DOCUMENT;
      recordHostDiagnostic({
        level: "error",
        component: "voice_provider_store",
        event: "load_failed",
        code: "invalid_voice_provider_store",
        ...hostDiagnosticErrorFields(error),
      });
      throw new Error("invalid_voice_provider_store");
    }
  }

  private async loadKeys(): Promise<StoredKeys> {
    try {
      const value = await readStrictJsonFile(this.keysPath);
      if (!record(value)) throw new Error("invalid_voice_provider_keys");
      const keys: { tts?: string; stt?: string } = {};
      for (const key of Object.keys(value)) {
        if (key !== "tts" && key !== "stt") throw new Error("invalid_voice_provider_keys");
        const secret = value[key];
        if (secret === undefined) continue;
        if (typeof secret !== "string" || secret.length === 0 || secret.length > MAX_API_KEY_LENGTH)
          throw new Error("invalid_voice_provider_keys");
        keys[key] = secret;
      }
      return Object.freeze(keys);
    } catch (error) {
      if (isNotFound(error)) return Object.freeze({});
      recordHostDiagnostic({
        level: "error",
        component: "voice_provider_store",
        event: "load_keys_failed",
        code: "invalid_voice_provider_keys",
        ...hostDiagnosticErrorFields(error),
      });
      throw error;
    }
  }
}

function mergeTts(
  current: StoredTtsRecord,
  update: VoiceProviderUpdateCommand["tts"],
  _keys: StoredKeys,
): StoredTtsRecord {
  const mode = update?.mode ?? current.mode;
  assertTtsMode(mode);
  const allowLoopbackHttp = update?.allowLoopbackHttp ?? current.allowLoopbackHttp;
  const rawBaseUrl = update?.baseUrl ?? current.baseUrl;
  const model = update?.model ?? current.model;
  const voice = update?.voice ?? current.voice;
  const locale = update?.locale ?? current.locale;
  assertStringLength(rawBaseUrl, MAX_ENDPOINT_LENGTH, "invalid_endpoint");
  assertStringLength(model, MAX_MODEL_LENGTH, "invalid_voice_provider_update");
  assertStringLength(voice, MAX_VOICE_LENGTH, "invalid_voice_provider_update");
  assertLocale(locale);
  assertKeyAction(update);
  const baseUrl = resolveStoredBaseUrl(mode, rawBaseUrl, allowLoopbackHttp);
  return Object.freeze({ mode, baseUrl, model, voice, locale, allowLoopbackHttp });
}

function mergeStt(
  current: StoredSttRecord,
  update: VoiceProviderUpdateCommand["stt"],
  _keys: StoredKeys,
): StoredSttRecord {
  const mode = update?.mode ?? current.mode;
  assertSttMode(mode);
  const allowLoopbackHttp = update?.allowLoopbackHttp ?? current.allowLoopbackHttp;
  const rawBaseUrl = update?.baseUrl ?? current.baseUrl;
  const model = update?.model ?? current.model;
  const locale = update?.locale ?? current.locale;
  assertStringLength(rawBaseUrl, MAX_ENDPOINT_LENGTH, "invalid_endpoint");
  assertStringLength(model, MAX_MODEL_LENGTH, "invalid_voice_provider_update");
  assertLocale(locale);
  assertKeyAction(update);
  const baseUrl = resolveStoredBaseUrl(mode, rawBaseUrl, allowLoopbackHttp);
  return Object.freeze({ mode, baseUrl, model, locale, allowLoopbackHttp });
}

function resolveStoredBaseUrl(mode: string, rawBaseUrl: string, allowLoopbackHttp: boolean): string {
  if (rawBaseUrl.length === 0) {
    if (requiresBaseUrl(mode)) throw new VoiceProviderInputError("invalid_endpoint");
    return "";
  }
  const normalized = normalizeVoiceProviderBaseUrl(rawBaseUrl, allowLoopbackHttp);
  if (normalized === null) throw new VoiceProviderInputError("invalid_endpoint");
  return normalized;
}

function requiresBaseUrl(mode: string): boolean {
  return mode === "openai_compatible" || mode === "local";
}

function resolveNextKeys(
  current: StoredKeys,
  ttsUpdate: VoiceProviderUpdateCommand["tts"],
  sttUpdate: VoiceProviderUpdateCommand["stt"],
): StoredKeys {
  const next: { tts?: string; stt?: string } = { ...current };
  for (const target of ["tts", "stt"] as const) {
    const update = target === "tts" ? ttsUpdate : sttUpdate;
    if (update === undefined) continue;
    if (update.clearApiKey === true) {
      delete next[target];
      continue;
    }
    if (update.apiKey === undefined) continue;
    const trimmed = update.apiKey.trim();
    if (trimmed.length === 0 || trimmed.length > MAX_API_KEY_LENGTH || hasUnpairedUtf16Surrogate(trimmed))
      throw new VoiceProviderInputError("invalid_api_key");
    next[target] = trimmed;
  }
  return Object.freeze(next);
}

function assertKeyAction(update: unknown): void {
  if (!record(update)) return;
  if (update.apiKey !== undefined && update.clearApiKey === true)
    throw new VoiceProviderInputError("invalid_voice_provider_update");
  if (update.clearApiKey !== undefined && typeof update.clearApiKey !== "boolean")
    throw new VoiceProviderInputError("invalid_voice_provider_update");
  if (update.apiKey !== undefined && typeof update.apiKey !== "string")
    throw new VoiceProviderInputError("invalid_voice_provider_update");
}

function isVoiceProviderMode<T extends string>(allowed: readonly T[], value: unknown): value is T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value);
}

function assertTtsMode(value: unknown): asserts value is VoiceProviderTtsMode {
  if (!isVoiceProviderMode(VOICE_PROVIDER_TTS_MODES, value))
    throw new VoiceProviderInputError("invalid_voice_provider_update");
}

function assertSttMode(value: unknown): asserts value is VoiceProviderSttMode {
  if (!isVoiceProviderMode(VOICE_PROVIDER_STT_MODES, value))
    throw new VoiceProviderInputError("invalid_voice_provider_update");
}

function assertStringLength(value: unknown, max: number, code: string): asserts value is string {
  if (typeof value !== "string" || value.length > max) throw new VoiceProviderInputError(code);
}

function assertLocale(value: unknown): asserts value is string {
  if (typeof value !== "string" || value.length > 64 || !LOCALE_PATTERN.test(value))
    throw new VoiceProviderInputError("invalid_voice_provider_update");
}

function isTtsUpdateShape(value: unknown): value is NonNullable<VoiceProviderUpdateCommand["tts"]> {
  if (!record(value)) return false;
  const allowed = new Set([
    "mode",
    "baseUrl",
    "model",
    "voice",
    "locale",
    "allowLoopbackHttp",
    "apiKey",
    "clearApiKey",
  ]);
  for (const key of Object.keys(value)) if (!allowed.has(key)) return false;
  if (value.mode !== undefined && typeof value.mode !== "string") return false;
  if (value.baseUrl !== undefined && typeof value.baseUrl !== "string") return false;
  if (value.model !== undefined && typeof value.model !== "string") return false;
  if (value.voice !== undefined && typeof value.voice !== "string") return false;
  if (value.locale !== undefined && typeof value.locale !== "string") return false;
  if (value.allowLoopbackHttp !== undefined && typeof value.allowLoopbackHttp !== "boolean") return false;
  if (value.apiKey !== undefined && typeof value.apiKey !== "string") return false;
  if (value.clearApiKey !== undefined && typeof value.clearApiKey !== "boolean") return false;
  return true;
}

function isSttUpdateShape(value: unknown): value is NonNullable<VoiceProviderUpdateCommand["stt"]> {
  if (!record(value)) return false;
  const allowed = new Set(["mode", "baseUrl", "model", "locale", "allowLoopbackHttp", "apiKey", "clearApiKey"]);
  for (const key of Object.keys(value)) if (!allowed.has(key)) return false;
  if (value.mode !== undefined && typeof value.mode !== "string") return false;
  if (value.baseUrl !== undefined && typeof value.baseUrl !== "string") return false;
  if (value.model !== undefined && typeof value.model !== "string") return false;
  if (value.locale !== undefined && typeof value.locale !== "string") return false;
  if (value.allowLoopbackHttp !== undefined && typeof value.allowLoopbackHttp !== "boolean") return false;
  if (value.apiKey !== undefined && typeof value.apiKey !== "string") return false;
  if (value.clearApiKey !== undefined && typeof value.clearApiKey !== "boolean") return false;
  return true;
}

export function normalizeVoiceProviderBaseUrl(value: string, allowLoopbackHttp: boolean): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_ENDPOINT_LENGTH) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username !== "" || url.password !== "") return null;
  if (url.hash !== "" || url.search !== "") return null;
  if (url.hostname === "") return null;
  const hostname = url.hostname.toLowerCase();
  const loopback = hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
  if (loopback) {
    if (url.protocol === "http:" && !allowLoopbackHttp) return null;
  } else {
    if (url.protocol !== "https:") return null;
    if (isPrivateHostname(hostname)) return null;
  }
  const path = url.pathname === "/" ? "" : url.pathname.replace(/\/+$/, "");
  return `${url.origin}${path}`;
}

function isPrivateHostname(hostname: string): boolean {
  if (hostname.startsWith("[") && hostname.endsWith("]")) return true;
  if (hostname === "0.0.0.0") return true;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (ipv4 === null) return false;
  const octets = ipv4.slice(1).map((part) => Number(part));
  if (octets.some((octet) => octet < 0 || octet > 255)) return true;
  const [a, b] = octets as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  return a >= 224;
}

function probeOutcomeForStatus(status: number): VoiceProviderProbeOutcome {
  if (status >= 200 && status < 300) return "connected";
  if (status === 401 || status === 403) return "unauthorized";
  if (status === 404) return "not_found";
  if (status === 429) return "rate_limited";
  if (status >= 500 && status < 600) return "endpoint_error";
  return "invalid_response";
}

function projectState(document: StoredDocument, keys: StoredKeys): VoiceProviderState {
  const ttsKey = keys.tts;
  const sttKey = keys.stt;
  const tts: VoiceProviderTtsRecord = Object.freeze({
    mode: document.tts.mode,
    baseUrl: document.tts.baseUrl,
    model: document.tts.model,
    voice: document.tts.voice,
    locale: document.tts.locale,
    allowLoopbackHttp: document.tts.allowLoopbackHttp,
    hasApiKey: typeof ttsKey === "string" && ttsKey.length > 0,
    apiKeyMask: maskApiKey(ttsKey),
  });
  const stt: VoiceProviderSttRecord = Object.freeze({
    mode: document.stt.mode,
    baseUrl: document.stt.baseUrl,
    model: document.stt.model,
    locale: document.stt.locale,
    allowLoopbackHttp: document.stt.allowLoopbackHttp,
    hasApiKey: typeof sttKey === "string" && sttKey.length > 0,
    apiKeyMask: maskApiKey(sttKey),
  });
  return Object.freeze({ revision: document.revision, tts, stt });
}

function maskApiKey(key: string | undefined): string | null {
  if (key === undefined || key.length === 0) return null;
  if (key.length <= 8) return "...";
  return `${key.slice(0, 3)}...${key.slice(-4)}`;
}

function validateDocument(value: unknown): StoredDocument {
  if (
    !record(value) ||
    value.schemaVersion !== SCHEMA_VERSION ||
    !isRevision(value.revision) ||
    !record(value.tts) ||
    !record(value.stt) ||
    !hasExactKeys(value, ["schemaVersion", "revision", "tts", "stt"])
  )
    throw new Error("invalid_voice_provider_store");
  const tts = validateTts(value.tts);
  const stt = validateStt(value.stt);
  return Object.freeze({ schemaVersion: SCHEMA_VERSION, revision: value.revision as number, tts, stt });
}

function validateTts(value: Record<string, unknown>): StoredTtsRecord {
  if (
    !hasExactKeys(value, ["mode", "baseUrl", "model", "voice", "locale", "allowLoopbackHttp"]) ||
    typeof value.mode !== "string" ||
    typeof value.baseUrl !== "string" ||
    typeof value.model !== "string" ||
    typeof value.voice !== "string" ||
    typeof value.locale !== "string" ||
    typeof value.allowLoopbackHttp !== "boolean"
  )
    throw new Error("invalid_voice_provider_store");
  if (!isVoiceProviderMode(VOICE_PROVIDER_TTS_MODES, value.mode)) throw new Error("invalid_voice_provider_store");
  if (
    value.baseUrl.length > MAX_ENDPOINT_LENGTH ||
    value.model.length > MAX_MODEL_LENGTH ||
    value.voice.length > MAX_VOICE_LENGTH ||
    value.locale.length > 64 ||
    !LOCALE_PATTERN.test(value.locale)
  )
    throw new Error("invalid_voice_provider_store");
  if (value.baseUrl.length === 0) {
    if (requiresBaseUrl(value.mode)) throw new Error("invalid_voice_provider_store");
  } else if (normalizeVoiceProviderBaseUrl(value.baseUrl, value.allowLoopbackHttp) !== value.baseUrl) {
    throw new Error("invalid_voice_provider_store");
  }
  return Object.freeze({
    mode: value.mode as VoiceProviderTtsMode,
    baseUrl: value.baseUrl,
    model: value.model,
    voice: value.voice,
    locale: value.locale,
    allowLoopbackHttp: value.allowLoopbackHttp,
  });
}

function validateStt(value: Record<string, unknown>): StoredSttRecord {
  if (
    !hasExactKeys(value, ["mode", "baseUrl", "model", "locale", "allowLoopbackHttp"]) ||
    typeof value.mode !== "string" ||
    typeof value.baseUrl !== "string" ||
    typeof value.model !== "string" ||
    typeof value.locale !== "string" ||
    typeof value.allowLoopbackHttp !== "boolean"
  )
    throw new Error("invalid_voice_provider_store");
  if (!isVoiceProviderMode(VOICE_PROVIDER_STT_MODES, value.mode)) throw new Error("invalid_voice_provider_store");
  if (
    value.baseUrl.length > MAX_ENDPOINT_LENGTH ||
    value.model.length > MAX_MODEL_LENGTH ||
    value.locale.length > 64 ||
    !LOCALE_PATTERN.test(value.locale)
  )
    throw new Error("invalid_voice_provider_store");
  if (value.baseUrl.length === 0) {
    if (requiresBaseUrl(value.mode)) throw new Error("invalid_voice_provider_store");
  } else if (normalizeVoiceProviderBaseUrl(value.baseUrl, value.allowLoopbackHttp) !== value.baseUrl) {
    throw new Error("invalid_voice_provider_store");
  }
  return Object.freeze({
    mode: value.mode as VoiceProviderSttMode,
    baseUrl: value.baseUrl,
    model: value.model,
    locale: value.locale,
    allowLoopbackHttp: value.allowLoopbackHttp,
  });
}

function serializeDocument(document: StoredDocument): string {
  return JSON.stringify({
    schemaVersion: document.schemaVersion,
    revision: document.revision,
    tts: {
      mode: document.tts.mode,
      baseUrl: document.tts.baseUrl,
      model: document.tts.model,
      voice: document.tts.voice,
      locale: document.tts.locale,
      allowLoopbackHttp: document.tts.allowLoopbackHttp,
    },
    stt: {
      mode: document.stt.mode,
      baseUrl: document.stt.baseUrl,
      model: document.stt.model,
      locale: document.stt.locale,
      allowLoopbackHttp: document.stt.allowLoopbackHttp,
    },
  });
}

function sameKeys(left: StoredKeys, right: StoredKeys): boolean {
  return left.tts === right.tts && left.stt === right.stt;
}

function isTarget(value: unknown): value is VoiceProviderTarget {
  return value === "tts" || value === "stt";
}

function isRevision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNotFound(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function isAbort(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error as { readonly name?: unknown }).name === "AbortError"
  );
}

function hasUnpairedUtf16Surrogate(value: string): boolean {
  return /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value);
}

type FileSnapshot = Readonly<{ existed: boolean; content: string }>;

async function snapshotFile(path: string): Promise<FileSnapshot> {
  try {
    return { existed: true, content: await readFile(path, "utf8") };
  } catch (error) {
    if (isNotFound(error)) return { existed: false, content: "" };
    throw error;
  }
}

async function restoreFile(path: string, snapshot: FileSnapshot): Promise<void> {
  try {
    if (snapshot.existed) await atomicWriteFile(path, snapshot.content);
    else await rm(path, { force: true });
  } catch (error) {
    recordHostDiagnostic({
      level: "error",
      component: "voice_provider_store",
      event: "rollback_failed",
      code: "rollback_failed",
      ...hostDiagnosticErrorFields(error),
    });
    throw error;
  }
}
