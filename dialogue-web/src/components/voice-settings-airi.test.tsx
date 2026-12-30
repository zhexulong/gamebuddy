import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { messages } from "../i18n";
import {
  validateVoicePreference,
  validateVoicePreferenceConsentCommand,
  validateVoiceProviderProbe,
  validateVoiceProviderState,
} from "../management-pipeline-api";
import { VoiceMicCalibrationSession } from "../voice-mic-calibration";
import { SpeechOnsetHangoverDetector } from "../voice-open-mic";
import { clampOutputVolume, playVoiceTestSample } from "../voice-playback-bridge";
import { formatHotkeyFromKeyboardEvent, validatePttHotkey } from "./VoiceCaptureHotkeySection";
import { VoiceSettingsPanel } from "./management-panels";
import { voicePreferenceCommand } from "./VoiceMicSettingsSection";
import { validateProviderBaseUrl, VoiceProvidersSettingsSection } from "./VoiceProvidersSettingsSection";

const en = messages("en");
const zh = messages("zh-CN");

void test("hotkey validator and formatter enforce modifier/function-key rules and reject reserved combos", () => {
  assert.deepEqual(validatePttHotkey("Ctrl+Shift+Space"), { ok: true, hotkey: "Ctrl+Shift+Space" });
  assert.deepEqual(validatePttHotkey("Alt+V"), { ok: true, hotkey: "Alt+V" });
  assert.deepEqual(validatePttHotkey("F9"), { ok: true, hotkey: "F9" });
  assert.deepEqual(validatePttHotkey("Ctrl+F13"), { ok: true, hotkey: "Ctrl+F13" });
  assert.equal(validatePttHotkey("A").ok, false);
  assert.equal(validatePttHotkey("Space").ok, false);
  assert.equal(validatePttHotkey("Shift+A").ok, false);
  assert.equal(validatePttHotkey("Alt+F4").ok, false);
  assert.equal(validatePttHotkey("F4").ok, false);
  assert.equal(validatePttHotkey("F13").ok, false);

  assert.equal(
    formatHotkeyFromKeyboardEvent({ key: " ", ctrlKey: true, altKey: false, metaKey: false, shiftKey: true }),
    "Ctrl+Shift+Space",
  );
  assert.equal(
    formatHotkeyFromKeyboardEvent({ key: "Shift", ctrlKey: false, altKey: false, metaKey: false, shiftKey: true }),
    null,
  );
});

void test("voice preference and provider API validators accept additive tuning fields and reject malformed payloads", () => {
  const pref = validateVoicePreference({
    revision: 4,
    disclosureVersion: "mimo-cloud-tts-v1",
    consent: "accepted",
    decidedAtMs: 1234,
    outputDevice: null,
    inputDevice: "wasapi:{0.0.1.00000000}.{abc-123}",
    micDisclosureVersion: "mic-open-v1",
    micConsent: "accepted",
    micDecidedAtMs: 1235,
    persona: "soft_maid",
    pttHotkey: "Alt+V",
    transcriptDeliveryMode: "manual_confirm",
    vadMode: "rms",
    vadSensitivity: 0.75,
    vadHangoverMs: 420,
    bargeInEnabled: false,
    bargeInSensitivity: 0.3,
    asrLocale: "en-US",
    outputVolume: 0.8,
    speechSpeed: 1.2,
    speechPitch: 0.95,
    stripActionBeats: false,
    gameSurfaceTtsEnabled: true,
  });
  assert.equal(pref.pttHotkey, "Alt+V");
  assert.equal(pref.transcriptDeliveryMode, "manual_confirm");
  assert.equal(pref.outputVolume, 0.8);

  const cmd = validateVoicePreferenceConsentCommand(
    voicePreferenceCommand("setVoiceSettings", 4, { outputVolume: 0.5, stripActionBeats: false }),
  );
  assert.deepEqual(cmd, {
    expectedRevision: 4,
    action: "setVoiceSettings",
    outputVolume: 0.5,
    stripActionBeats: false,
  });

  assert.throws(() =>
    validateVoicePreference({
      revision: 1,
      disclosureVersion: null,
      consent: "undecided",
      decidedAtMs: null,
      outputDevice: null,
      persona: null,
      outputVolume: 2,
    }),
  );

  const providerState = validateVoiceProviderState({
    revision: 2,
    tts: {
      mode: "openai_compatible",
      baseUrl: "http://127.0.0.1:8880/v1",
      model: "kokoro",
      voice: "af_heart",
      locale: "auto",
      allowLoopbackHttp: true,
      hasApiKey: true,
      apiKeyMask: "sk-...1234",
    },
    stt: {
      mode: "builtin_groq",
      baseUrl: "",
      model: "",
      locale: "auto",
      allowLoopbackHttp: false,
      hasApiKey: false,
      apiKeyMask: null,
    },
  });
  assert.equal(providerState.tts.hasApiKey, true);
  assert.deepEqual(validateVoiceProviderProbe({ outcome: "connected", target: "tts" }), {
    outcome: "connected",
    target: "tts",
  });
});

void test("provider URL guard requires HTTPS on public hosts and explicit opt-in on loopback HTTP", () => {
  assert.equal(validateProviderBaseUrl("https://api.example.com/v1", false), null);
  assert.equal(validateProviderBaseUrl("http://api.example.com/v1", true), "https_required");
  assert.equal(validateProviderBaseUrl("http://127.0.0.1:8880/v1", false), "loopback_opt_in_required");
  assert.equal(validateProviderBaseUrl("http://127.0.0.1:8880/v1", true), null);
  assert.equal(validateProviderBaseUrl("http://localhost:8000/v1", true), null);
});

void test("zero cold-start getUserMedia, consent/loopback refusal, and clean teardown on stop", async () => {
  let getUserMediaCalls = 0;
  let trackStopped = 0;
  let contextClosed = 0;

  const session = new VoiceMicCalibrationSession({
    inputDeviceId: "wasapi:{mic-1}",
    isLoopbackDevice: false,
    getUserMedia: async () => {
      getUserMediaCalls += 1;
      return {
        getTracks: () => [
          {
            readyState: "live",
            stop: () => {
              trackStopped += 1;
            },
          },
        ],
      };
    },
    audioContextFactory: () => ({
      state: "running",
      sampleRate: 16_000,
      close: () => {
        contextClosed += 1;
      },
      createMediaStreamSource: () => ({ connect: () => undefined }),
      createAnalyser: () => ({
        fftSize: 1024,
        getFloatTimeDomainData: (buf: Float32Array) => buf.fill(0),
      }),
    }),
  });

  // Never calls getUserMedia on construction
  assert.equal(getUserMediaCalls, 0);

  // Refuses without mic consent
  await assert.rejects(() => session.start("undecided"), /mic_consent_required/);
  assert.equal(getUserMediaCalls, 0);

  // Refuses loopback endpoint
  const loopback = new VoiceMicCalibrationSession({
    isLoopbackDevice: true,
    getUserMedia: async () => {
      getUserMediaCalls += 1;
      return { getTracks: () => [] };
    },
  });
  await assert.rejects(() => loopback.start("accepted"), /mic_loopback_unsupported/);
  assert.equal(getUserMediaCalls, 0);

  // Starts when explicitly requested with consent, then tears down cleanly
  await session.start("accepted");
  assert.equal(getUserMediaCalls, 1);
  assert.equal(session.snapshot.active, true);
  session.stop();
  assert.equal(session.snapshot.active, false);
  assert.equal(trackStopped, 1);
  assert.equal(contextClosed, 1);
});

void test("VoiceSettingsPanel renders all 4 AIRI groups and explicit key != consent notice without cold-start capture", () => {
  const html = renderToStaticMarkup(
    <VoiceSettingsPanel
      voiceView={{
        kind: "ready",
        pending: false,
        devices: { devices: [], inputDevices: [], defaultSelectable: true },
        preference: {
          revision: 1,
          disclosureVersion: "mimo-cloud-tts-v1",
          consent: "accepted",
          decidedAtMs: 10,
          outputDevice: null,
          inputDevice: null,
          micDisclosureVersion: "mic-open-v1",
          micConsent: "accepted",
          micDecidedAtMs: 11,
          persona: "soft_maid",
          outputVolume: 0.7,
        },
      }}
      labels={en}
      onAccept={() => undefined}
      onRevoke={() => undefined}
      onSelectDevice={() => undefined}
      onSelectPersona={() => undefined}
      onMicAction={() => undefined}
      onUpdateSettings={() => undefined}
      onTestVoice={() => undefined}
      providersView={{
        kind: "ready",
        pending: false,
        state: {
          revision: 1,
          tts: {
            mode: "builtin_mimo",
            baseUrl: "",
            model: "",
            voice: "",
            locale: "auto",
            allowLoopbackHttp: false,
            hasApiKey: true,
            apiKeyMask: "sk-...9999",
          },
          stt: {
            mode: "builtin_groq",
            baseUrl: "",
            model: "",
            locale: "auto",
            allowLoopbackHttp: false,
            hasApiKey: false,
            apiKeyMask: null,
          },
        },
      }}
    />,
  );
  assert.match(html, /data-voice-capture-group/);
  assert.match(html, /data-voice-playout-group/);
  assert.match(html, /data-voice-mic-settings/);
  assert.match(html, /data-voice-providers-group/);
  assert.match(html, /data-voice-key-not-consent-notice/);
  assert.match(html, /sk-\.\.\.9999/);
  assert.match(html, /data-voice-hotkey-record/);
  assert.match(html, /data-voice-test-output/);

  // Verify ZH copy renders cleanly too
  const zhProviders = renderToStaticMarkup(
    <VoiceProvidersSettingsSection providersView={{ kind: "unavailable" }} labels={zh} />,
  );
  assert.match(zhProviders, /BYOK/);
});

void test("playback volume clamping, offline test chime, and dynamic VAD option update", async () => {
  assert.equal(clampOutputVolume(-1), 0);
  assert.equal(clampOutputVolume(2), 1);
  assert.equal(clampOutputVolume(0.4), 0.4);
  assert.equal(clampOutputVolume(Number.NaN), 1);

  let closed = false;
  let started = false;
  const played = await playVoiceTestSample({
    volume: 0.5,
    pitch: 1.2,
    durationMs: 80,
    audioContextFactory: () => ({
      state: "running",
      currentTime: 0,
      destination: {},
      close: () => {
        closed = true;
      },
      createOscillator: () => ({
        type: "sine",
        frequency: { setValueAtTime: () => undefined },
        connect: () => undefined,
        start: () => {
          started = true;
        },
        stop: () => undefined,
      }),
      createGain: () => ({ gain: { value: 1 }, connect: () => undefined }),
    }),
  });
  assert.equal(played, true);
  assert.equal(started, true);
  assert.equal(closed, true);

  const detector = new SpeechOnsetHangoverDetector({ rmsThreshold: 0.5, onsetFrames: 1, hangoverFrames: 1 });
  const quietFrame = new Float32Array(16).fill(0.1);
  assert.equal(detector.pushFrame(quietFrame).speech, false);
  detector.updateOptions({ rmsThreshold: 0.05 });
  assert.equal(detector.pushFrame(quietFrame).speech, true);
});
