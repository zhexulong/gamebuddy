import { hasExactKeys, isNonNegativeSafeInteger, isRecord } from "./memory-curate-api";
import { TavernProtocolError } from "./reference-pipeline-api";
import { isOptionalVoiceInputDevices, type TavernVoiceDevicesV1 } from "./voice-devices-v1";

export type TavernVoiceSettingsPatchV1 = Readonly<{
  pttHotkey?: string | null;
  transcriptDeliveryMode?: "auto_submit" | "manual_confirm";
  vadMode?: "silero" | "rms";
  vadSensitivity?: number;
  vadHangoverMs?: number;
  bargeInEnabled?: boolean;
  bargeInSensitivity?: number;
  asrLocale?: string | null;
  outputVolume?: number;
  speechSpeed?: number;
  speechPitch?: number;
  stripActionBeats?: boolean;
  gameSurfaceTtsEnabled?: boolean;
}>;

export type TavernVoiceProviderTtsModeV1 = "builtin_mimo" | "openai_compatible" | "local";
export type TavernVoiceProviderSttModeV1 = "builtin_groq" | "local_sensevoice" | "openai_compatible" | "local";

export type TavernVoiceProviderTtsV1 = Readonly<{
  mode: TavernVoiceProviderTtsModeV1;
  baseUrl: string;
  model: string;
  voice: string;
  locale: string;
  allowLoopbackHttp: boolean;
  hasApiKey: boolean;
  apiKeyMask: string | null;
}>;

export type TavernVoiceProviderSttV1 = Readonly<{
  mode: TavernVoiceProviderSttModeV1;
  baseUrl: string;
  model: string;
  locale: string;
  allowLoopbackHttp: boolean;
  hasApiKey: boolean;
  apiKeyMask: string | null;
}>;

export type TavernVoiceProviderStateV1 = Readonly<{
  revision: number;
  tts: TavernVoiceProviderTtsV1;
  stt: TavernVoiceProviderSttV1;
}>;

export type TavernVoiceProviderProbeOutcomeV1 =
  | "connected"
  | "unauthorized"
  | "not_found"
  | "rate_limited"
  | "invalid_endpoint"
  | "endpoint_error"
  | "unreachable"
  | "timeout"
  | "invalid_response";

export type TavernVoiceProviderProbeV1 = Readonly<{
  outcome: TavernVoiceProviderProbeOutcomeV1;
  target: "tts" | "stt";
}>;

export type TavernVoiceProviderUpdateCommandV1 = Readonly<{
  expectedRevision: number;
  tts?: Readonly<{
    mode?: TavernVoiceProviderTtsModeV1;
    baseUrl?: string;
    model?: string;
    voice?: string;
    locale?: string;
    allowLoopbackHttp?: boolean;
    apiKey?: string;
    clearApiKey?: boolean;
  }>;
  stt?: Readonly<{
    mode?: TavernVoiceProviderSttModeV1;
    baseUrl?: string;
    model?: string;
    locale?: string;
    allowLoopbackHttp?: boolean;
    apiKey?: string;
    clearApiKey?: boolean;
  }>;
}>;

export const VOICE_PREFERENCE_KEYS = [
  "revision",
  "disclosureVersion",
  "consent",
  "decidedAtMs",
  "outputDevice",
  "persona",
] as const;
export const VOICE_PREFERENCE_MIC_KEYS = [
  "inputDevice",
  "micDisclosureVersion",
  "micConsent",
  "micDecidedAtMs",
] as const;

export const VOICE_PREFERENCE_TUNING_KEYS = [
  "pttHotkey",
  "transcriptDeliveryMode",
  "vadMode",
  "vadSensitivity",
  "vadHangoverMs",
  "bargeInEnabled",
  "bargeInSensitivity",
  "asrLocale",
  "outputVolume",
  "speechSpeed",
  "speechPitch",
  "stripActionBeats",
  "gameSurfaceTtsEnabled",
] as const;

const PTT_HOTKEY_PATTERN = /^(?:Ctrl\+|Alt\+|Shift\+|Win\+){0,4}(?:F(?:1[0-9]|2[0-4]|[1-9])|Space|[A-Z0-9])$/;
const ASR_LOCALE_PATTERN = /^(?:auto|[A-Za-z]{2,8}(?:-[A-Za-z0-9]{2,16}){0,3})$/;
const VOICE_PROVIDER_MODES_TTS = ["builtin_mimo", "openai_compatible", "local"] as const;
const VOICE_PROVIDER_MODES_STT = ["builtin_groq", "local_sensevoice", "openai_compatible", "local"] as const;
const VOICE_PROVIDER_OUTCOMES = [
  "connected",
  "unauthorized",
  "not_found",
  "rate_limited",
  "invalid_endpoint",
  "endpoint_error",
  "unreachable",
  "timeout",
  "invalid_response",
] as const;

function inRange(value: unknown, min: number, max: number): boolean {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

function isMember<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value);
}

export function isValidVoiceSettingsFields(value: Record<string, unknown>): boolean {
  if (
    value.pttHotkey !== undefined &&
    value.pttHotkey !== null &&
    !(typeof value.pttHotkey === "string" && value.pttHotkey.length <= 48 && PTT_HOTKEY_PATTERN.test(value.pttHotkey))
  )
    return false;
  if (
    value.transcriptDeliveryMode !== undefined &&
    value.transcriptDeliveryMode !== "auto_submit" &&
    value.transcriptDeliveryMode !== "manual_confirm"
  )
    return false;
  if (value.vadMode !== undefined && value.vadMode !== "silero" && value.vadMode !== "rms") return false;
  if (value.vadSensitivity !== undefined && !inRange(value.vadSensitivity, 0.05, 0.95)) return false;
  if (
    value.vadHangoverMs !== undefined &&
    !(Number.isInteger(value.vadHangoverMs) && inRange(value.vadHangoverMs, 100, 2000))
  )
    return false;
  if (value.bargeInEnabled !== undefined && typeof value.bargeInEnabled !== "boolean") return false;
  if (value.bargeInSensitivity !== undefined && !inRange(value.bargeInSensitivity, 0, 1)) return false;
  if (
    value.asrLocale !== undefined &&
    value.asrLocale !== null &&
    !(typeof value.asrLocale === "string" && value.asrLocale.length <= 64 && ASR_LOCALE_PATTERN.test(value.asrLocale))
  )
    return false;
  if (value.outputVolume !== undefined && !inRange(value.outputVolume, 0, 1)) return false;
  if (value.speechSpeed !== undefined && !inRange(value.speechSpeed, 0.5, 2)) return false;
  if (value.speechPitch !== undefined && !inRange(value.speechPitch, 0.5, 2)) return false;
  if (value.stripActionBeats !== undefined && typeof value.stripActionBeats !== "boolean") return false;
  if (value.gameSurfaceTtsEnabled !== undefined && typeof value.gameSurfaceTtsEnabled !== "boolean") return false;
  return true;
}

function isVoiceProviderTts(value: unknown): value is TavernVoiceProviderTtsV1 {
  return (
    isRecord(value) &&
    hasExactKeys(value, [
      "mode",
      "baseUrl",
      "model",
      "voice",
      "locale",
      "allowLoopbackHttp",
      "hasApiKey",
      "apiKeyMask",
    ]) &&
    isMember(value.mode, VOICE_PROVIDER_MODES_TTS) &&
    typeof value.baseUrl === "string" &&
    typeof value.model === "string" &&
    typeof value.voice === "string" &&
    typeof value.locale === "string" &&
    typeof value.allowLoopbackHttp === "boolean" &&
    typeof value.hasApiKey === "boolean" &&
    (value.apiKeyMask === null || typeof value.apiKeyMask === "string")
  );
}

function isVoiceProviderStt(value: unknown): value is TavernVoiceProviderSttV1 {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["mode", "baseUrl", "model", "locale", "allowLoopbackHttp", "hasApiKey", "apiKeyMask"]) &&
    isMember(value.mode, VOICE_PROVIDER_MODES_STT) &&
    typeof value.baseUrl === "string" &&
    typeof value.model === "string" &&
    typeof value.locale === "string" &&
    typeof value.allowLoopbackHttp === "boolean" &&
    typeof value.hasApiKey === "boolean" &&
    (value.apiKeyMask === null || typeof value.apiKeyMask === "string")
  );
}

export function validateVoiceProviderState(value: unknown): TavernVoiceProviderStateV1 {
  if (
    !(
      isRecord(value) &&
      hasExactKeys(value, ["revision", "tts", "stt"]) &&
      isNonNegativeSafeInteger(value.revision) &&
      isVoiceProviderTts(value.tts) &&
      isVoiceProviderStt(value.stt)
    )
  )
    throw new TavernProtocolError();
  return value as TavernVoiceProviderStateV1;
}

export function validateVoiceProviderProbe(value: unknown): TavernVoiceProviderProbeV1 {
  if (
    !(
      isRecord(value) &&
      hasExactKeys(value, ["outcome", "target"]) &&
      isMember(value.outcome, VOICE_PROVIDER_OUTCOMES) &&
      (value.target === "tts" || value.target === "stt")
    )
  )
    throw new TavernProtocolError();
  return value as TavernVoiceProviderProbeV1;
}

export function isVoiceOutputDeviceRecord(value: unknown): value is Readonly<{ id: string; name: string }> {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["id", "name"]) &&
    typeof value.id === "string" &&
    /^waveout:[0-9]{1,4}$/.test(value.id) &&
    typeof value.name === "string" &&
    value.name.length >= 1 &&
    value.name.length <= 128
  );
}

export function validateVoiceDevices(value: unknown): TavernVoiceDevicesV1 {
  const ok =
    isRecord(value) &&
    Object.keys(value).every((key) => key === "devices" || key === "inputDevices" || key === "defaultSelectable") &&
    "devices" in value &&
    "defaultSelectable" in value &&
    Array.isArray(value.devices) &&
    value.devices.length <= 32 &&
    value.devices.every(isVoiceOutputDeviceRecord) &&
    isOptionalVoiceInputDevices(value.inputDevices) &&
    value.defaultSelectable === true;
  if (!ok) throw new TavernProtocolError();
  return value as TavernVoiceDevicesV1;
}

export function isVoicePreferenceShape(
  value: unknown,
  hasKeys: (record: Record<string, unknown>, allowed: readonly string[], required: readonly string[]) => boolean,
  isDisclosureVersion: (v: unknown) => boolean,
  isConsent: (v: unknown) => boolean,
  isInputDevice: (v: unknown) => boolean,
  isPersona: (v: unknown) => boolean,
): boolean {
  if (!isRecord(value)) return false;
  return (
    hasKeys(
      value,
      [...VOICE_PREFERENCE_KEYS, ...VOICE_PREFERENCE_MIC_KEYS, ...VOICE_PREFERENCE_TUNING_KEYS],
      VOICE_PREFERENCE_KEYS,
    ) &&
    isNonNegativeSafeInteger(value.revision) &&
    (value.disclosureVersion === null || isDisclosureVersion(value.disclosureVersion)) &&
    isConsent(value.consent) &&
    (value.decidedAtMs === null || isNonNegativeSafeInteger(value.decidedAtMs)) &&
    (value.outputDevice === null ||
      (typeof value.outputDevice === "string" && /^waveout:[0-9]{1,4}$/.test(value.outputDevice))) &&
    isPersona(value.persona) &&
    (value.consent === "undecided"
      ? value.disclosureVersion === null && value.decidedAtMs === null
      : value.decidedAtMs !== null &&
        (value.consent !== "accepted" || value.disclosureVersion === "mimo-cloud-tts-v1")) &&
    (value.inputDevice === undefined || isInputDevice(value.inputDevice)) &&
    isValidVoiceSettingsFields(value)
  );
}

export function isVoicePreferenceCommand(
  value: unknown,
  isInputDevice: (v: unknown) => boolean,
  isPersona: (v: unknown) => boolean,
): boolean {
  if (!(isRecord(value) && isNonNegativeSafeInteger(value.expectedRevision))) return false;
  if (value.action === "accept" || value.action === "acceptMicConsent")
    return (
      hasExactKeys(value, ["expectedRevision", "action", "disclosureVersion"]) &&
      value.disclosureVersion === (value.action === "accept" ? "mimo-cloud-tts-v1" : "mic-open-v1")
    );
  if (value.action === "setOutputDevice")
    return (
      hasExactKeys(value, ["expectedRevision", "action", "outputDevice"]) &&
      (value.outputDevice === null ||
        (typeof value.outputDevice === "string" && /^waveout:[0-9]{1,4}$/.test(value.outputDevice)))
    );
  if (value.action === "setInputDevice")
    return hasExactKeys(value, ["expectedRevision", "action", "inputDevice"]) && isInputDevice(value.inputDevice);
  if (value.action === "setPersona")
    return hasExactKeys(value, ["expectedRevision", "action", "persona"]) && isPersona(value.persona);
  if (value.action === "setVoiceSettings")
    return (
      Object.keys(value).every(
        (key) =>
          key === "expectedRevision" ||
          key === "action" ||
          (VOICE_PREFERENCE_TUNING_KEYS as readonly string[]).includes(key),
      ) && isValidVoiceSettingsFields(value)
    );
  if (value.action === "revokeMicConsent" || value.action === "revoke")
    return hasExactKeys(value, ["expectedRevision", "action"]);
  return false;
}

export type VoiceProviderApiMethods = Readonly<{
  readVoiceProviders?(): Promise<TavernVoiceProviderStateV1>;
  updateVoiceProviders?(
    command: TavernVoiceProviderUpdateCommandV1,
    csrfToken: string,
  ): Promise<TavernVoiceProviderStateV1>;
  testVoiceProvider?(
    expectedRevision: number,
    target: "tts" | "stt",
    csrfToken: string,
  ): Promise<TavernVoiceProviderProbeV1>;
}>;

export function createVoiceProviderApiMethods(
  fetchLike: typeof fetch,
  exchange: <T>(
    f: typeof fetch,
    method: "GET" | "PUT" | "POST",
    path: string,
    status: number,
    validate: (v: unknown) => T,
    headers?: Record<string, string>,
    body?: unknown,
  ) => Promise<T>,
  isOpaqueHandle: (v: unknown) => v is string,
): Required<VoiceProviderApiMethods> {
  return {
    readVoiceProviders: () =>
      exchange(fetchLike, "GET", "/api/tavern/v1/settings/voice-providers", 200, validateVoiceProviderState),
    updateVoiceProviders: (command, csrfToken) => {
      if (!(isRecord(command) && isNonNegativeSafeInteger(command.expectedRevision) && isOpaqueHandle(csrfToken)))
        throw new TavernProtocolError();
      return exchange(
        fetchLike,
        "PUT",
        "/api/tavern/v1/settings/voice-providers",
        200,
        validateVoiceProviderState,
        { "Content-Type": "application/json", "x-csrf-token": csrfToken },
        command,
      );
    },
    testVoiceProvider: (expectedRevision, target, csrfToken) => {
      if (!(isNonNegativeSafeInteger(expectedRevision) && isOpaqueHandle(csrfToken))) throw new TavernProtocolError();
      return exchange(
        fetchLike,
        "POST",
        "/api/tavern/v1/settings/voice-providers/test",
        200,
        validateVoiceProviderProbe,
        { "Content-Type": "application/json", "x-csrf-token": csrfToken },
        { expectedRevision, target },
      );
    },
  };
}
