import { readFile } from "node:fs/promises";
import type { AsrProvider, Mixer, TtsProvider } from "./gateway.js";
import { GroqWhisperAsrProvider } from "./groq.js";
import { MimoTtsProvider, MIMO_TTS_PERSONAS, type MimoTtsAdmission, type MimoTtsPersonaId } from "./mimo.js";
import { auditSenseVoiceAssets, type SenseVoiceAssetManifest, SenseVoiceCliAsrProvider } from "./sensevoice.js";
import { startVoiceGateway } from "./server.js";
import { createStreamingWindowsAudioMixer, type StreamingWindowsAudioMixer } from "./streaming-windows-audio.js";
import { listWindowsOutputDevices } from "./windows-audio.js";
import { listWindowsInputDevices, type WindowsInputSelection, WindowsPttCapture } from "./windows-capture.js";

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
const port = Number.parseInt(process.env.GAMEBUDDY_VOICE_PORT ?? "49731", 10);
const token = process.env.GAMEBUDDY_VOICE_TOKEN ?? "";
if (!Number.isInteger(port) || port < 1 || port > 65_535 || !/^[A-Za-z0-9_-]{16,256}$/.test(token)) {
  console.error(
    "Set GAMEBUDDY_VOICE_TOKEN (16+ opaque characters) and optional GAMEBUDDY_VOICE_PORT before starting Voice Gateway.",
  );
  process.exitCode = 2;
} else {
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
  const mixer = await configuredMixer();
  const capture = await configuredCapture(asr, captureAdmitted);
  const tts = candidateTts === undefined ? undefined : await verifyTtsAgainstMixer(candidateTts, mixer);
  const gateway = await startVoiceGateway({
    port,
    token,
    asr,
    tts,
    mixer,
    capture,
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
            }))
        : undefined,
  });
  const status = gateway.capabilities.ready ? "voice ready" : "voice unavailable";
  console.log(`GameBuddy Voice Gateway listening on 127.0.0.1:${gateway.port} (protocol v1; ${status}).`);
  const shutdown = async () => {
    await gateway.close();
    // Resident-stream mixer owns a child process; stop it (stop frame) and
    // wait for the child to exit so a closed gateway never leaks PowerShell.
    const closeMixer = (mixer as { close?: unknown }).close;
    if (typeof closeMixer === "function") {
      await (closeMixer as () => Promise<void>)();
    }
    process.exit(0);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

/** Real ASR is opt-in and fail-closed: Groq cloud ASR or audited local SenseVoice. */
async function configuredAsr(): Promise<AsrProvider | undefined> {
  const groqKey = process.env.GROQ_API_KEY;
  if (groqKey !== undefined && groqKey.trim().length >= 16) {
    return new GroqWhisperAsrProvider({ apiKey: groqKey.trim() });
  }
  const path = process.env.GAMEBUDDY_SENSEVOICE_ASSET_MANIFEST;
  if (path === undefined || path.length === 0) return undefined;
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
async function configuredTts(admission: MimoTtsAdmission | undefined): Promise<MimoTtsProvider | undefined> {
  if (admission === undefined) return undefined;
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
async function verifyTtsAgainstMixer(candidate: MimoTtsProvider, mixer: Mixer): Promise<TtsProvider | undefined> {
  if (mixer.ready !== true || !("probePcm" in mixer) || typeof mixer.probePcm !== "function") return undefined;
  try {
    const job: Parameters<MimoTtsProvider["synthesize"]>[0] = {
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
      return candidate.markReadyAfterProbe();
    }
  } catch {
    mixer.stop();
  }
  return undefined;
}

/** `default` is Windows' current default output; explicit waveOut endpoints do not fall back. */
async function configuredMixer(): Promise<Mixer> {
  const selected = process.env.GAMEBUDDY_WINDOWS_OUTPUT_DEVICE;
  if (selected === undefined || selected.length === 0) return unavailableMixer;
  if (process.platform !== "win32") return unavailableMixer;
  try {
    // Resident-stream render: the device opens once and micro-chunks stride
    // stdin, so 20ms playback and prompt barge-in are physically possible.
    return await createStreamingWindowsAudioMixer(selected);
  } catch {
    return unavailableMixer;
  }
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
    return new WindowsPttCapture(selection);
  } catch {
    return undefined;
  }
}
