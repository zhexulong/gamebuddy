import { REQUIRED_PCM_FORMAT } from "./gateway.js";
import type { AsrProvider, SpeechJob, TtsProvider } from "./gateway.js";
import { pcm16ToWav } from "./sensevoice.js";

export const OPENAI_COMPATIBLE_ASR_DEFAULT_MODEL = "whisper-1";
export const OPENAI_COMPATIBLE_TTS_DEFAULT_MODEL = "tts-1";
export const OPENAI_COMPATIBLE_TTS_DEFAULT_VOICE = "alloy";

const MAX_PCM_BYTES = 25 * 1024 * 1024;
const MAX_TTS_AUDIO_BYTES = 8 * 1024 * 1024;
const MAX_PROMPT_CHARS = 4096;

type OpenAiCompatibleTransportOptions = Readonly<{
  baseUrl: string;
  apiKey: string;
  expectedHost?: string;
  allowLoopbackHttp?: boolean;
  fetch?: typeof fetch;
}>;

export type OpenAiCompatibleAsrOptions = OpenAiCompatibleTransportOptions &
  Readonly<{
    model?: string;
    prompt?: string;
    sampleRate?: number;
  }>;

export type OpenAiCompatibleTtsOptions = OpenAiCompatibleTransportOptions &
  Readonly<{
    model?: string;
    voice?: string;
    voiceByProfile?: Readonly<Record<string, string>>;
    responseFormat?: "pcm";
    sampleRate?: number;
  }>;

type Transport = Readonly<{
  endpoint: string;
  apiKey: string;
  fetchImpl: typeof fetch;
  secrets: readonly string[];
}>;

function buildTransport(pathSuffix: string, options: OpenAiCompatibleTransportOptions): Transport {
  const url = parseBaseUrl(options.baseUrl, options.allowLoopbackHttp === true);
  if (options.expectedHost !== undefined) {
    const expected = normalizeExpectedHost(options.expectedHost, url.protocol);
    if (expected !== url.host.toLowerCase()) throw new Error("openai_compatible_expected_host_mismatch");
  }
  const apiKey = validateApiKey(options.apiKey);
  const fetchImpl = options.fetch ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new Error("openai_compatible_fetch_unavailable");
  return Object.freeze({
    endpoint: buildEndpoint(url, pathSuffix),
    apiKey,
    fetchImpl,
    secrets: Object.freeze([apiKey]),
  });
}

function parseBaseUrl(baseUrl: string, allowLoopbackHttp: boolean): URL {
  if (typeof baseUrl !== "string") throw new Error("openai_compatible_base_url_invalid");
  const trimmed = baseUrl.trim();
  if (
    trimmed.length === 0 ||
    /[\u0000-\u001f\u007f]/.test(trimmed) ||
    trimmed.includes("?") ||
    trimmed.includes("#")
  ) {
    throw new Error("openai_compatible_base_url_invalid");
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error("openai_compatible_base_url_invalid");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("openai_compatible_base_url_scheme_not_allowed");
  }
  if (url.username !== "" || url.password !== "") {
    throw new Error("openai_compatible_base_url_userinfo_not_allowed");
  }
  if (url.search !== "" || url.hash !== "") {
    throw new Error("openai_compatible_base_url_query_not_allowed");
  }
  const hostname = url.hostname.toLowerCase();
  const loopback = hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]";
  if (!loopback && isPrivateOrNonPublicHost(hostname)) {
    throw new Error("openai_compatible_private_host_not_allowed");
  }
  if (url.protocol === "http:") {
    if (!loopback) throw new Error("openai_compatible_https_required");
    if (!allowLoopbackHttp) throw new Error("openai_compatible_loopback_http_not_allowed");
  }
  return url;
}

function isPrivateOrNonPublicHost(hostname: string): boolean {
  if (hostname.startsWith("[") && hostname.endsWith("]")) {
    const inner = hostname.slice(1, -1);
    if (inner === "::" || inner.startsWith("::ffff:")) return true;
    if (inner.startsWith("fe") || inner.startsWith("fc") || inner.startsWith("fd") || inner.startsWith("ff")) {
      return true;
    }
    return false;
  }
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)) {
    const octets = hostname.split(".").map((part) => Number.parseInt(part, 10));
    const first = octets[0] ?? 0;
    const second = octets[1] ?? 0;
    if (first === 0 || first === 10 || first === 127) return true;
    if (first === 100 && second >= 64 && second <= 127) return true;
    if (first === 169 && second === 254) return true;
    if (first === 172 && second >= 16 && second <= 31) return true;
    if (first === 192 && second === 168) return true;
    if (first >= 224) return true;
    return false;
  }
  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal")
  ) {
    return true;
  }
  return !hostname.includes(".");
}

function normalizeExpectedHost(expectedHost: string, protocol: string): string {
  if (typeof expectedHost !== "string") throw new Error("openai_compatible_expected_host_invalid");
  const trimmed = expectedHost.trim().toLowerCase();
  if (trimmed.length === 0 || /[\s/?#@\\]/.test(trimmed) || trimmed.includes("://")) {
    throw new Error("openai_compatible_expected_host_invalid");
  }
  let parsed: URL;
  try {
    parsed = new URL(`${protocol}//${trimmed}`);
  } catch {
    throw new Error("openai_compatible_expected_host_invalid");
  }
  if (parsed.username !== "" || parsed.password !== "" || parsed.pathname !== "/" || parsed.search !== "" || parsed.hash !== "") {
    throw new Error("openai_compatible_expected_host_invalid");
  }
  return parsed.host.toLowerCase();
}

function validateApiKey(apiKey: unknown): string {
  if (typeof apiKey !== "string") throw new Error("openai_compatible_api_key_not_configured");
  const trimmed = apiKey.trim();
  if (trimmed.length === 0 || /[\r\n\u0000]/.test(trimmed)) {
    throw new Error("openai_compatible_api_key_not_configured");
  }
  return trimmed;
}

function validateModel(model: string | undefined, fallback: string): string {
  if (model === undefined) return fallback;
  const trimmed = model.trim();
  if (trimmed.length === 0 || trimmed.length > 128) throw new Error("openai_compatible_model_invalid");
  return trimmed;
}

function validateSampleRate(sampleRate: number | undefined): void {
  if (sampleRate !== undefined && sampleRate !== REQUIRED_PCM_FORMAT.sampleRate) {
    throw new Error("openai_compatible_sample_rate_not_supported");
  }
}

function buildEndpoint(base: URL, pathSuffix: string): string {
  const trimmedPath = base.pathname.replace(/\/+$/, "");
  const endpointPath = trimmedPath.endsWith("/v1")
    ? `${trimmedPath}${pathSuffix}`
    : `${trimmedPath}/v1${pathSuffix}`;
  const endpoint = new URL(base.href);
  endpoint.pathname = endpointPath;
  endpoint.search = "";
  endpoint.hash = "";
  return endpoint.toString();
}

function sanitizeError(error: unknown, secrets: readonly string[]): string {
  let message =
    error instanceof Error
      ? `${error.message}${error.cause instanceof Error ? ` ${error.cause.message}` : ""}`
      : typeof error === "string"
        ? error
        : "unknown";
  for (const secret of secrets) {
    if (secret.length > 0) message = message.split(secret).join("<redacted>");
  }
  message = message
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer <redacted>")
    .replace(/\b(?:sk|gsk|xai|api|token|secret)[-_][A-Za-z0-9_-]+/gi, "<redacted>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  return message.length > 0 ? message : "unknown";
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function isRedirectError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current !== undefined; depth += 1) {
    if (current instanceof Error && /redirect/i.test(current.message)) return true;
    if (typeof current === "object" && current !== null && "cause" in current) {
      current = (current as { cause?: unknown }).cause;
    } else {
      break;
    }
  }
  return false;
}

async function discardBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    return;
  }
}

async function sendRequest(
  transport: Transport,
  init: Readonly<{ headers: Record<string, string>; body: FormData | string }>,
  signal: AbortSignal,
  cancelCode: string,
): Promise<Response> {
  if (signal.aborted) throw new Error(cancelCode);
  let response: Response;
  try {
    response = await transport.fetchImpl(transport.endpoint, {
      method: "POST",
      headers: init.headers,
      body: init.body,
      signal,
      redirect: "error",
    });
  } catch (error) {
    if (signal.aborted || isAbortError(error)) throw new Error(cancelCode);
    if (isRedirectError(error)) throw new Error("openai_compatible_redirect_rejected");
    throw new Error(`openai_compatible_network_error:${sanitizeError(error, transport.secrets)}`);
  }
  if (signal.aborted) {
    await discardBody(response);
    throw new Error(cancelCode);
  }
  return response;
}

function safeStatus(response: Response): number {
  return Number.isInteger(response.status) && response.status >= 0 && response.status <= 999 ? response.status : 0;
}

export class OpenAiCompatibleAsrProvider implements AsrProvider {
  public readonly providerId = "openai-compatible-asr";
  public readonly modelRevision: string;
  readonly #transport: Transport;
  readonly #prompt: string | undefined;

  public constructor(options: OpenAiCompatibleAsrOptions) {
    validateSampleRate(options.sampleRate);
    this.#transport = buildTransport("/audio/transcriptions", options);
    this.modelRevision = validateModel(options.model, OPENAI_COMPATIBLE_ASR_DEFAULT_MODEL);
    if (options.prompt !== undefined) {
      if (typeof options.prompt !== "string" || options.prompt.length > MAX_PROMPT_CHARS) {
        throw new Error("openai_compatible_prompt_invalid");
      }
      const trimmed = options.prompt.trim();
      this.#prompt = trimmed.length > 0 ? trimmed : undefined;
    }
  }

  public async transcribe(pcm16: Uint8Array, locale: string, signal: AbortSignal): Promise<string> {
    if (signal.aborted) throw new Error("asr_cancelled");
    if (!(pcm16 instanceof Uint8Array) || pcm16.byteLength === 0 || pcm16.byteLength % 2 !== 0) {
      throw new Error("invalid_pcm16_audio");
    }
    if (pcm16.byteLength > MAX_PCM_BYTES) throw new Error("audio_payload_too_large");

    const wav = pcm16ToWav(pcm16);
    const formData = new FormData();
    formData.append("file", new Blob([Buffer.from(wav)], { type: "audio/wav" }), "speech.wav");
    formData.append("model", this.modelRevision);
    if (typeof locale === "string" && locale.length > 0) {
      const language = locale.split(/[-_]/)[0]?.toLowerCase();
      if (language !== undefined && /^[a-z]{2,3}$/.test(language)) formData.append("language", language);
    }
    if (this.#prompt !== undefined) formData.append("prompt", this.#prompt);

    const response = await sendRequest(
      this.#transport,
      {
        headers: { Authorization: `Bearer ${this.#transport.apiKey}` },
        body: formData,
      },
      signal,
      "asr_cancelled",
    );
    if (!response.ok) {
      await discardBody(response);
      throw new Error(`openai_compatible_transcription_failed:http_${safeStatus(response)}`);
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch (error) {
      if (signal.aborted || isAbortError(error)) throw new Error("asr_cancelled");
      throw new Error("openai_compatible_invalid_json_response");
    }
    if (
      typeof body === "object" &&
      body !== null &&
      "text" in body &&
      typeof (body as { text: unknown }).text === "string"
    ) {
      return (body as { text: string }).text.trim();
    }
    throw new Error("openai_compatible_unexpected_response_format");
  }
}

export class OpenAiCompatibleTtsProvider implements TtsProvider {
  public readonly providerId = "openai-compatible-tts";
  public readonly modelRevision: string;
  public readonly ready = true;
  public readonly capabilities = Object.freeze({ perUtteranceDirection: false });
  readonly #transport: Transport;
  readonly #voice: string | undefined;
  readonly #voiceByProfile: Readonly<Record<string, string>> | undefined;

  public constructor(options: OpenAiCompatibleTtsOptions) {
    validateSampleRate(options.sampleRate);
    this.#transport = buildTransport("/audio/speech", options);
    this.modelRevision = validateModel(options.model, OPENAI_COMPATIBLE_TTS_DEFAULT_MODEL);
    if (options.responseFormat !== undefined && options.responseFormat !== "pcm") {
      throw new Error("openai_compatible_response_format_unsupported");
    }
    if (options.voice !== undefined) {
      const voice = options.voice.trim();
      if (voice.length === 0 || voice.length > 128) throw new Error("openai_compatible_voice_invalid");
      this.#voice = voice;
    }
    if (options.voiceByProfile !== undefined) {
      const validated: Record<string, string> = {};
      for (const [profile, voice] of Object.entries(options.voiceByProfile)) {
        if (profile.length === 0 || typeof voice !== "string" || voice.trim().length === 0 || voice.length > 128) {
          throw new Error("openai_compatible_voice_invalid");
        }
        validated[profile] = voice.trim();
      }
      this.#voiceByProfile = Object.freeze(validated);
    }
  }

  public supportsVoiceProfile(voiceProfile: string): boolean {
    if (voiceProfile.length === 0) return false;
    if (this.#voiceByProfile !== undefined && this.#voiceByProfile[voiceProfile] !== undefined) return true;
    return this.#voice !== undefined || this.#voiceByProfile === undefined;
  }

  public async *synthesize(job: SpeechJob, signal: AbortSignal): AsyncIterable<Uint8Array> {
    if (signal.aborted) throw new Error("tts_cancelled");
    if (typeof job.text !== "string" || job.text.trim().length === 0) {
      throw new Error("openai_compatible_empty_input");
    }
    const voice = this.#voiceByProfile?.[job.voiceProfile] ?? this.#voice ?? OPENAI_COMPATIBLE_TTS_DEFAULT_VOICE;
    if (this.#voiceByProfile !== undefined && this.#voiceByProfile[job.voiceProfile] === undefined && this.#voice === undefined) {
      throw new Error("openai_compatible_voice_profile_not_configured");
    }
    const response = await sendRequest(
      this.#transport,
      {
        headers: {
          Authorization: `Bearer ${this.#transport.apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: this.modelRevision,
          input: job.text,
          voice,
          response_format: "pcm",
        }),
      },
      signal,
      "tts_cancelled",
    );
    if (!response.ok) {
      await discardBody(response);
      throw new Error(`openai_compatible_speech_failed:http_${safeStatus(response)}`);
    }
    let audio: Uint8Array;
    try {
      audio = new Uint8Array(await response.arrayBuffer());
    } catch (error) {
      if (signal.aborted || isAbortError(error)) throw new Error("tts_cancelled");
      throw new Error("openai_compatible_invalid_audio_response");
    }
    if (signal.aborted) throw new Error("tts_cancelled");
    if (audio.byteLength === 0) throw new Error("openai_compatible_empty_audio");
    if (audio.byteLength > MAX_TTS_AUDIO_BYTES) throw new Error("openai_compatible_audio_payload_too_large");
    if (audio.byteLength % 2 !== 0) throw new Error("openai_compatible_invalid_pcm16_audio");
    yield audio;
  }
}

export type OpenAiCompatibleEndpointProbeOptions = Readonly<{
  kind: "tts" | "stt";
  baseUrl: string;
  apiKey: string;
  model?: string;
  voice?: string;
  allowLoopbackHttp?: boolean;
  fetch?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
}>;

export type OpenAiCompatibleEndpointProbeErrorCode =
  | "invalid_endpoint"
  | "unauthorized"
  | "not_found"
  | "rate_limited"
  | "unreachable"
  | "timeout"
  | "endpoint_error"
  | "invalid_response";

export type OpenAiCompatibleEndpointProbeResult =
  | Readonly<{ ok: true }>
  | Readonly<{ ok: false; code: OpenAiCompatibleEndpointProbeErrorCode }>;

const ENDPOINT_PROBE_TIMEOUT_MS = 5_000;
const ENDPOINT_PROBE_MAX_JSON_BYTES = 64 * 1024;

export async function probeOpenAiCompatibleEndpoint(
  options: OpenAiCompatibleEndpointProbeOptions,
): Promise<OpenAiCompatibleEndpointProbeResult> {
  const failure = (code: OpenAiCompatibleEndpointProbeErrorCode): OpenAiCompatibleEndpointProbeResult => ({
    ok: false,
    code,
  });
  let endpoint: string;
  let apiKey: string;
  let fetchImpl: typeof fetch;
  let model: string;
  let voice: string | undefined;
  try {
    if (options.kind !== "tts" && options.kind !== "stt") return failure("invalid_endpoint");
    const baseUrl = parseBaseUrl(options.baseUrl, options.allowLoopbackHttp === true);
    endpoint = buildEndpoint(baseUrl, options.kind === "tts" ? "/audio/speech" : "/audio/transcriptions");
    apiKey = validateApiKey(options.apiKey);
    model = validateModel(
      options.model,
      options.kind === "tts" ? OPENAI_COMPATIBLE_TTS_DEFAULT_MODEL : OPENAI_COMPATIBLE_ASR_DEFAULT_MODEL,
    );
    if (options.kind === "tts") {
      if (options.voice === undefined) {
        voice = OPENAI_COMPATIBLE_TTS_DEFAULT_VOICE;
      } else {
        const trimmed = options.voice.trim();
        if (trimmed.length === 0 || trimmed.length > 128) return failure("invalid_endpoint");
        voice = trimmed;
      }
    }
    fetchImpl = options.fetch ?? globalThis.fetch;
    if (typeof fetchImpl !== "function") return failure("invalid_endpoint");
  } catch {
    return failure("invalid_endpoint");
  }
  if (options.signal?.aborted) return failure("timeout");
  const controller = new AbortController();
  const abortFromCaller = (): void => controller.abort();
  options.signal?.addEventListener("abort", abortFromCaller, { once: true });
  const timeoutMs =
    typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : ENDPOINT_PROBE_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  const abortPromise = new Promise<never>((_resolve, reject) => {
    const abort = (): void => {
      if (!controller.signal.aborted) controller.abort();
      reject(new DOMException("aborted", "AbortError"));
    };
    if (controller.signal.aborted) abort();
    else controller.signal.addEventListener("abort", abort, { once: true });
  });
  void abortPromise.catch(() => undefined);
  try {
    let headers: Record<string, string>;
    let body: FormData | string;
    if (options.kind === "tts") {
      headers = {
        Authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      };
      body = JSON.stringify({
        model,
        input: ".",
        voice,
        response_format: "pcm",
      });
    } else {
      headers = { Authorization: `Bearer ${apiKey}` };
      const formData = new FormData();
      const wav = pcm16ToWav(new Uint8Array([0, 0]));
      formData.append("file", new Blob([Buffer.from(wav)], { type: "audio/wav" }), "probe.wav");
      formData.append("model", model);
      body = formData;
    }
    let response: Response;
    try {
      response = await Promise.race([
        fetchImpl(endpoint, {
          method: "POST",
          headers,
          body,
          signal: controller.signal,
          redirect: "error",
        }),
        abortPromise,
      ]);
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error)) return failure("timeout");
      if (isRedirectError(error)) return failure("endpoint_error");
      return failure("unreachable");
    }
    const status = safeStatus(response);
    if (status === 401 || status === 403) {
      await discardBody(response);
      return failure("unauthorized");
    }
    if (status === 404) {
      await discardBody(response);
      return failure("not_found");
    }
    if (status === 429) {
      await discardBody(response);
      return failure("rate_limited");
    }
    if (status < 200 || status >= 300) {
      await discardBody(response);
      return failure("endpoint_error");
    }
    if (options.kind === "tts") {
      const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
      if (contentType.includes("application/json")) {
        await discardBody(response);
        return failure("invalid_response");
      }
      let prefix: Uint8Array;
      try {
        prefix = await Promise.race([readProbeBytes(response, 1), abortPromise]);
      } catch (error) {
        if (controller.signal.aborted || isAbortError(error)) return failure("timeout");
        return failure("invalid_response");
      }
      return prefix.byteLength > 0 ? { ok: true } : failure("invalid_response");
    }
    let payload: Uint8Array;
    try {
      payload = await Promise.race([
        readProbeBytes(response, ENDPOINT_PROBE_MAX_JSON_BYTES),
        abortPromise,
      ]);
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error)) return failure("timeout");
      return failure("invalid_response");
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder("utf-8").decode(payload));
    } catch {
      return failure("invalid_response");
    }
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      typeof (parsed as { text?: unknown }).text !== "string"
    ) {
      return failure("invalid_response");
    }
    return { ok: true };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", abortFromCaller);
  }
}

async function readProbeBytes(response: Response, limit: number): Promise<Uint8Array> {
  if (response.body === null) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    return bytes.subarray(0, limit);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < limit) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value === undefined || value.byteLength === 0) continue;
      const take = value.subarray(0, limit - total);
      chunks.push(take);
      total += take.byteLength;
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      /* stream may already be closed */
    }
    try {
      reader.releaseLock();
    } catch {
      /* stream may already be released */
    }
  }
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}
