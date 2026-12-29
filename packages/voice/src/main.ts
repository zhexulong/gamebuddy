import { readFile } from "node:fs/promises";
import type { AsrProvider, Mixer, TtsProvider } from "./gateway.js";
import { GroqWhisperAsrProvider } from "./groq.js";
import { MimoTtsProvider, MIMO_TTS_PERSONAS, type MimoTtsAdmission, type MimoTtsPersonaId } from "./mimo.js";
import { OpenAiCompatibleAsrProvider, OpenAiCompatibleTtsProvider } from "./openai-compatible.js";
import { auditSenseVoiceAssets, type SenseVoiceAssetManifest, SenseVoiceCliAsrProvider } from "./sensevoice.js";
import { startVoiceGateway } from "./server.js";
import { createStreamingWindowsAudioMixer, type StreamingWindowsAudioMixer } from "./streaming-windows-audio.js";
import { listWindowsOutputDevices } from "./windows-audio.js";
import { listWindowsInputDevices, type WindowsInputSelection, WindowsPttCapture } from "./windows-capture.js";
import { createWebPlaybackBridgeMixer, WEB_PLAYBACK_BRIDGE_PLAYBACK_MODE } from "./web-playback-mixer.js";
import {
  createVoicePlaybackBridgeTransport,
  parseVoicePlaybackBridgeUrl,
  parseVoicePlaybackMode,
  VOICE_PLAYBACK_BRIDGE_TOKEN_ENV,
  VOICE_PLAYBACK_BRIDGE_TOKEN_PATTERN,
  VOICE_PLAYBACK_BRIDGE_URL_ENV,
  VOICE_PLAYBACK_MODE_ENV,
  VOICE_PLAYBACK_WEBVIEW2_BRIDGE_MODE,
  VOICE_PLAYBACK_WINMM_MODE,
} from "./web-playback-bridge-sink.js";

// Optional: load local operator environment (e.g. GROQ_API_KEY, MIMO_API_KEY) from .env.local
for (const envPath of [".env.local", "../.env.local"]) {
  try {
    process.loadEnvFile?.(envPath);
    break;
  } catch {
    // optional local file
  }
}

// Windows output is opt-in. `default` asks Windows to resolve its current
// multimedia output device for every open; an explicit `waveout:N` endpoint
// never silently falls back to another device.
const unavailableMixer: Mixer = { ready: false, play() {}, stop() {} };

type MixedPlayback = Readonly<{ mixer: Mixer; close(): Promise<void> }>;

async function runVoiceMain(): Promise<void> {
  const port = Number.parseInt(process.env.GAMEBUDDY_VOICE_PORT ?? "49731", 10);
  const token = process.env.GAMEBUDDY_VOICE_TOKEN ?? "";
  const stripActionBeats = parseStripActionBeats(process.env.GAMEBUDDY_VOICE_STRIP_ACTION_BEATS);
  const rawLocale = process.env.GAMEBUDDY_VOICE_ASR_LOCALE?.trim();
  let defaultLocale: string | undefined;
  if (rawLocale !== undefined && rawLocale.length > 0) {
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(rawLocale)) {
      console.error("GAMEBUDDY_VOICE_ASR_LOCALE must be a bounded locale tag.");
      process.exitCode = 2;
      return;
    }
    defaultLocale = rawLocale;
  }
  let playbackMode: ReturnType<typeof parseVoicePlaybackMode>;
  try {
    playbackMode = parseVoicePlaybackMode(process.env[VOICE_PLAYBACK_MODE_ENV]);
  } catch {
    console.error("GAMEBUDDY_VOICE_PLAYBACK_MODE must be winmm or webview2_bridge.");
    process.exitCode = 2;
    return;
  }
  const bridgeConfig = playbackMode === VOICE_PLAYBACK_WEBVIEW2_BRIDGE_MODE ? bridgeConfigFromEnv() : undefined;
  if (
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65_535 ||
    !/^[A-Za-z0-9_-]{16,256}$/.test(token) ||
    (playbackMode === VOICE_PLAYBACK_WEBVIEW2_BRIDGE_MODE && bridgeConfig === undefined)
  ) {
    console.error(
      "Set GAMEBUDDY_VOICE_TOKEN (16+ opaque characters), optional GAMEBUDDY_VOICE_PORT, and a valid GAMEBUDDY_VOICE_PLAYBACK_BRIDGE_URL/TOKEN for webview2_bridge before starting Voice Gateway.",
    );
    process.exitCode = 2;
    return;
  }
  try {
    const asr = await configuredAsr();
    // Environment credentials/configuration are not player consent. This
    // executable has no product-owned admission/vault authority, so cloud TTS
    // stays unavailable until its parent composition supplies one explicitly.
    // Cloud speech is enabled only when the Desktop supervisor explicitly
    // injects its launch-only admission. A direct `pnpm start` (or a stale
    // child environment) remains text-only; this is not inferred from the key.
    const speechAdmission = process.env.GAMEBUDDY_VOICE_CLOUD_TTS_ADMISSION === "desktop-consent-v1"
      ? Object.freeze({ assertCurrent() {} })
      : undefined;
    const captureAdmitted = captureAdmissionFromEnv(process.env.GAMEBUDDY_VOICE_CAPTURE_ADMISSION);
    const candidateTts = await configuredTts(speechAdmission);
    const playback = await configuredMixer(playbackMode, bridgeConfig);
    const mixer = playback.mixer;
    const capture = await configuredCapture(asr, captureAdmitted);
    const tts = candidateTts === undefined ? undefined : await verifyTtsAgainstMixer(candidateTts, mixer);
    const gateway = await startVoiceGateway({
      port,
      token,
      asr,
      tts,
      mixer,
      capture,
      stripActionBeats,
      ...(defaultLocale === undefined ? {} : { defaultLocale }),
      // Read-only endpoint enumeration for the Host settings surface. The
      // enumerator is Windows-only and fails closed to an empty list on other
      // platforms; device names never enter public gateway state.
      listOutputDevices:
        process.platform === "win32"
          ? async () => (await listWindowsOutputDevices()).map((device) => ({ id: device.id, name: device.name }))
          : undefined,
      listInputDevices:
        process.platform === "win32"
          ? async () =>
              (await listWindowsInputDevices()).map((device) => ({
                id: device.id,
                name: device.name,
                ...(device.isLoopback === undefined ? {} : { isLoopback: device.isLoopback }),
                ...(device.endpointId === undefined ? {} : { endpointId: device.endpointId }),
              }))
          : undefined,
    });
    const status = gateway.capabilities.ready ? "voice ready" : "voice unavailable";
    console.log(`GameBuddy Voice Gateway listening on 127.0.0.1:${gateway.port} (protocol v1; ${status}).`);
    const shutdown = async () => {
      await gateway.close();
      // Resident-stream mixer owns a child process; stop it (stop frame) and
      // wait for the child to exit so a closed gateway never leaks PowerShell.
      await playback.close();
      const closeCapture = (capture as { close?: unknown } | undefined)?.close;
      if (typeof closeCapture === "function") {
        await (closeCapture as () => Promise<void>)();
      }
      process.exit(0);
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  } catch (error) {
    console.error(`GameBuddy Voice Gateway unavailable: ${startupFailureReason(error)}`);
    process.exitCode = 1;
  }
}

function bridgeConfigFromEnv(): Readonly<{ url: string; token: string }> | undefined {
  const url = process.env[VOICE_PLAYBACK_BRIDGE_URL_ENV];
  const token = process.env[VOICE_PLAYBACK_BRIDGE_TOKEN_ENV];
  if (url === undefined || url.length === 0 || token === undefined || !VOICE_PLAYBACK_BRIDGE_TOKEN_PATTERN.test(token)) {
    return undefined;
  }
  try {
    parseVoicePlaybackBridgeUrl(url);
    return Object.freeze({ url, token });
  } catch {
    return undefined;
  }
}

function startupFailureReason(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  return /^[a-z0-9_:-]{1,96}$/i.test(message) ? message : "voice_gateway_startup_failed";
}

await runVoiceMain();

function parseStripActionBeats(value: string | undefined): boolean {
  if (value === undefined) return true;
  const normalized = value.trim().toLowerCase();
  return normalized !== "0" && normalized !== "false";
}

function nonEmptyEnv(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Real ASR is opt-in and fail-closed: Groq cloud ASR, audited local SenseVoice, or explicit OpenAI-compatible BYOK. */
async function configuredAsr(): Promise<AsrProvider | undefined> {
  const selected = nonEmptyEnv(process.env.GAMEBUDDY_VOICE_ASR_PROVIDER)?.toLowerCase();
  if (selected !== undefined) {
    if (selected === "groq") {
      return new GroqWhisperAsrProvider({ apiKey: process.env.GROQ_API_KEY?.trim() ?? "" });
    }
    if (selected === "sensevoice") {
      const senseVoice = await configuredSenseVoiceAsr(true);
      if (senseVoice === undefined) throw new Error("sensevoice_manifest_missing");
      return senseVoice;
    }
    if (selected === "openai_compatible") {
      const model = nonEmptyEnv(process.env.GAMEBUDDY_VOICE_ASR_MODEL);
      return new OpenAiCompatibleAsrProvider({
        baseUrl: process.env.GAMEBUDDY_VOICE_ASR_BASE_URL ?? "",
        apiKey: process.env.GAMEBUDDY_VOICE_ASR_API_KEY ?? "",
        ...(model === undefined ? {} : { model }),
        allowLoopbackHttp: process.env.GAMEBUDDY_VOICE_ASR_ALLOW_LOOPBACK_HTTP === "1",
      });
    }
    throw new Error("voice_asr_provider_invalid");
  }
  const groqKey = process.env.GROQ_API_KEY;
  if (groqKey !== undefined && groqKey.trim().length >= 16) {
    return new GroqWhisperAsrProvider({ apiKey: groqKey.trim() });
  }
  return await configuredSenseVoiceAsr(false);
}

async function configuredSenseVoiceAsr(required: boolean): Promise<SenseVoiceCliAsrProvider | undefined> {
  const path = process.env.GAMEBUDDY_SENSEVOICE_ASSET_MANIFEST;
  if (path === undefined || path.length === 0) {
    if (required) throw new Error("sensevoice_manifest_missing");
    return undefined;
  }
  let manifest: SenseVoiceAssetManifest;
  try {
    manifest = JSON.parse(await readFile(path, "utf8")) as SenseVoiceAssetManifest;
  } catch {
    throw new Error("sensevoice_manifest_unreadable");
  }
  await auditSenseVoiceAssets(manifest);
  return new SenseVoiceCliAsrProvider(manifest);
}

/** Cloud TTS is separately opt-in; missing key/profile/admission remains text-only. */
async function configuredTts(admission: MimoTtsAdmission | undefined): Promise<TtsProvider | undefined> {
  if (admission === undefined) return undefined;
  const selected = nonEmptyEnv(process.env.GAMEBUDDY_VOICE_TTS_PROVIDER)?.toLowerCase();
  if (selected !== undefined && selected !== "mimo" && selected !== "openai_compatible") {
    throw new Error("voice_tts_provider_invalid");
  }
  if (selected === "openai_compatible") {
    const model = nonEmptyEnv(process.env.GAMEBUDDY_VOICE_TTS_MODEL);
    const voice =
      nonEmptyEnv(process.env.GAMEBUDDY_VOICE_TTS_VOICE) ??
      nonEmptyEnv(process.env.GAMEBUDDY_MIMO_VOICE) ??
      "alloy";
    return new OpenAiCompatibleTtsProvider({
      baseUrl: process.env.GAMEBUDDY_VOICE_TTS_BASE_URL ?? "",
      apiKey: process.env.GAMEBUDDY_VOICE_TTS_API_KEY ?? "",
      ...(model === undefined ? {} : { model }),
      voiceByProfile: { "companion.default": voice },
      allowLoopbackHttp: process.env.GAMEBUDDY_VOICE_TTS_ALLOW_LOOPBACK_HTTP === "1",
    });
  }
  const apiKey = process.env.MIMO_API_KEY;
  const voice = process.env.GAMEBUDDY_MIMO_VOICE;
  const persona = process.env.GAMEBUDDY_MIMO_PERSONA;
  // personaByProfile maps each profile to a named voice persona (the
  // voice-layer adaptation point for character cards); explicit voice is an
  // operator override. Unknown persona/voice values fail fast below.
  if (apiKey === undefined || (voice === undefined && persona === undefined)) return undefined;
  const personaByProfile =
    persona === undefined || persona.trim().length === 0
      ? undefined
      : (() => {
          const trimmed = persona.trim();
          // Fail fast: an unknown persona is a configuration error.
          if (MIMO_TTS_PERSONAS[trimmed as MimoTtsPersonaId] === undefined)
            throw new Error(`mimo_persona_unknown: companion.default=${trimmed}`);
          return { "companion.default": trimmed as MimoTtsPersonaId };
        })();
  const voiceByProfile = voice === undefined || voice.trim().length === 0 ? undefined : { "companion.default": voice.trim() };
  // GAMEBUDDY_MIMO_STYLE stays the raw operator override; persona presets
  // provide the natural stylistic hint when no explicit style is set.
  const style = process.env.GAMEBUDDY_MIMO_STYLE;
  const styleByProfile = style === undefined || style.trim().length === 0 ? undefined : { "companion.default": style.trim() };
  // Prove that the configured credential/profile can produce a bounded PCM
  // chunk before speech is published. Errors deliberately collapse to an
  // unavailable surface and never expose provider response text or secrets.
  return new MimoTtsProvider({
    apiKey,
    ...(voiceByProfile === undefined ? {} : { voiceByProfile }),
    ...(personaByProfile === undefined ? {} : { personaByProfile }),
    ...(styleByProfile === undefined ? {} : { styleByProfile }),
    admission,
  });
}

/** Provider readiness is not publishable until its actual PCM opens/writes/completes on the chosen Windows output. */
async function verifyTtsAgainstMixer(candidate: TtsProvider, mixer: Mixer): Promise<TtsProvider | undefined> {
  if (mixer.ready !== true || !("probePcm" in mixer) || typeof mixer.probePcm !== "function") return undefined;
  try {
    const job: Parameters<TtsProvider["synthesize"]>[0] = {
      jobId: "voice_probe",
      sessionId: "voice_probe",
      epoch: 0,
      sourceEventId: "voice_probe",
      text: "。",
      locale: "zh-CN",
      voiceProfile: "companion.default",
      expiresAtMs: Date.now() + 12_000,
      interruptible: true,
    };
    for await (const pcm16 of candidate.synthesize(job, AbortSignal.timeout(12_000))) {
      await mixer.probePcm(pcm16);
      const markReady = (candidate as { markReadyAfterProbe?: unknown }).markReadyAfterProbe;
      return typeof markReady === "function" ? (markReady as () => TtsProvider).call(candidate) : candidate;
    }
  } catch {
    mixer.stop();
  }
  return undefined;
}

/** `default` is Windows' current default output; explicit waveOut endpoints do not fall back. */
async function configuredMixer(
  mode: ReturnType<typeof parseVoicePlaybackMode>,
  bridge: Readonly<{ url: string; token: string }> | undefined,
): Promise<MixedPlayback> {
  if (mode === VOICE_PLAYBACK_WEBVIEW2_BRIDGE_MODE) {
    if (bridge === undefined) throw new Error("voice_playback_bridge_config_missing");
    const transport = await createVoicePlaybackBridgeTransport({ url: bridge.url, token: bridge.token });
    const mixer = createWebPlaybackBridgeMixer({
      mode: WEB_PLAYBACK_BRIDGE_PLAYBACK_MODE,
      resolveSink: (binding) => transport.sinkFor(binding),
      enabled: () => transport.ready,
      probePcm: (pcm16) => transport.probePcm(pcm16),
    });
    return Object.freeze({
      mixer,
      async close() {
        try {
          mixer.close();
        } finally {
          await transport.close();
        }
      },
    });
  }
  if (mode !== VOICE_PLAYBACK_WINMM_MODE) throw new Error("voice_playback_mode_invalid");
  const selected = process.env.GAMEBUDDY_WINDOWS_OUTPUT_DEVICE;
  let mixer: Mixer = unavailableMixer;
  if (selected !== undefined && selected.length > 0 && process.platform === "win32") {
    try {
      // Resident-stream render: the device opens once and micro-chunks stride
      // stdin, so 20ms playback and prompt barge-in are physically possible.
      mixer = await createStreamingWindowsAudioMixer(selected);
    } catch {
      mixer = unavailableMixer;
    }
  }
  const close = async (): Promise<void> => {
    const closeMixer = (mixer as { close?: unknown }).close;
    if (typeof closeMixer === "function") await (closeMixer as () => Promise<void>)();
  };
  return Object.freeze({ mixer, close });
}

/**
 * Capture admission is independent of cloud TTS consent:
 * - unset: keep the legacy gate (capture available when ASR and Windows device exist);
 * - "desktop-mic-consent-v1": admitted;
 * - any other explicit value ("denied", "revoked", "undecided", unknown): disabled.
 */
function captureAdmissionFromEnv(value: string | undefined): boolean {
  return value === undefined || value === "desktop-mic-consent-v1";
}

/**
 * With audited ASR on Windows, capture follows the OS default unless the user
 * explicitly pins an endpoint. Do not sample at startup: a quiet microphone
 * must not make the user-selected/default device unavailable. Real driver open
 * and bounded PCM are checked only during an explicit PTT lifecycle.
 */
async function configuredCapture(
  asr: AsrProvider | undefined,
  captureAdmitted: boolean,
): Promise<WindowsPttCapture | undefined> {
  if (!captureAdmitted || asr === undefined || process.platform !== "win32") return undefined;
  const selected = process.env.GAMEBUDDY_WINDOWS_INPUT_DEVICE;
  const selection = (selected === undefined || selected.length === 0 ? "default" : selected) as WindowsInputSelection;
  try {
    const capture = new WindowsPttCapture(selection);
    // Warm the resident capture helper once at startup (compile + ready line);
    // it opens no device until an explicit PTT capture command arrives.
    void capture.warmUp().catch(() => undefined);
    return capture;
  } catch {
    return undefined;
  }
}
