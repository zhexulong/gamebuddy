import { type ReactElement, useEffect, useRef, useState } from "react";
import { getClientDiagnostics, recordClientDiagnostic } from "../client-diagnostics";
import type { messages } from "../i18n";
import type { PlayerPreferenceConsentState } from "../player-preference-consent-states.generated";
import type {
  TavernVoiceDevicesV1,
  TavernVoicePreferenceConsentCommandV1,
  TavernVoiceSettingsPatchV1,
} from "../management-pipeline-api";
import {
  resolveVoiceFailureHint,
  voiceFailureHintFromEntries,
  voiceFailureInputFromUnknown,
} from "../voice-failure-hints";
import { type MicCalibrationSnapshot, VoiceMicCalibrationSession } from "../voice-mic-calibration";
import type { VoiceView } from "./management-panels";

export type VoicePreferenceAction =
  | "accept"
  | "revoke"
  | "setOutputDevice"
  | "setInputDevice"
  | "acceptMicConsent"
  | "revokeMicConsent"
  | "setPersona"
  | "setVoiceSettings";

export type VoiceMicAction = "acceptMicConsent" | "revokeMicConsent" | "setInputDevice";

export function voicePreferenceCommand(
  action: VoicePreferenceAction,
  expectedRevision: number,
  value: string | null | TavernVoiceSettingsPatchV1 = null,
): TavernVoicePreferenceConsentCommandV1 {
  if (action === "accept") {
    return { action, expectedRevision, disclosureVersion: "mimo-cloud-tts-v1" };
  }
  if (action === "acceptMicConsent") {
    return { action, expectedRevision, disclosureVersion: "mic-open-v1" };
  }
  if (action === "setOutputDevice") {
    return { action, expectedRevision, outputDevice: typeof value === "string" ? value : null };
  }
  if (action === "setInputDevice") {
    return { action, expectedRevision, inputDevice: typeof value === "string" ? value : null };
  }
  if (action === "setPersona") {
    return { action, expectedRevision, persona: typeof value === "string" ? value : null };
  }
  if (action === "setVoiceSettings") {
    const patch = typeof value === "object" && value !== null ? value : {};
    return { action, expectedRevision, ...patch };
  }
  if (action === "revokeMicConsent") {
    return { action, expectedRevision };
  }
  return { action, expectedRevision };
}

function micConsentLabel(consent: PlayerPreferenceConsentState, labels: ReturnType<typeof messages>): string {
  if (consent === "accepted") return labels.voiceMicConsentAccepted;
  if (consent === "revoked") return labels.voiceMicConsentRevoked;
  return labels.voiceMicConsentUndecided;
}

function VoiceMicCalibrationControls({
  pending,
  micConsent,
  inputDevice,
  inputDevices,
  vadSensitivity,
  labels,
}: Readonly<{
  pending: boolean;
  micConsent: PlayerPreferenceConsentState;
  inputDevice: string | null;
  inputDevices: NonNullable<TavernVoiceDevicesV1["inputDevices"]>;
  vadSensitivity: number;
  labels: ReturnType<typeof messages>;
}>): ReactElement {
  const calibrationRef = useRef<VoiceMicCalibrationSession | null>(null);
  const [failureHint, setFailureHint] = useState<string | null>(null);
  const [meter, setMeter] = useState<MicCalibrationSnapshot>({
    active: false,
    levelPercent: 0,
    dbfs: -60,
    speaking: false,
    hasSample: false,
  });

  useEffect(() => {
    if (micConsent !== "accepted" && calibrationRef.current !== null) {
      calibrationRef.current.stop();
    }
  }, [micConsent]);

  useEffect(() => {
    return () => {
      calibrationRef.current?.stop();
      calibrationRef.current = null;
    };
  }, []);

  const micTestLabel =
    micConsent === "accepted"
      ? meter.active
        ? labels.voiceMicTestStop
        : labels.voiceMicTestStart
      : `${labels.voiceMicTestStart}: ${labels.voiceOpenMicConsentRequired}`;

  const toggleMicTest = (): void => {
    if (meter.active) {
      calibrationRef.current?.stop();
      return;
    }
    if (micConsent !== "accepted") return;
    const selected = inputDevices.find((candidate) => candidate.id === inputDevice);
    if (selected?.isLoopback === true) return;
    setFailureHint(null);
    const session = new VoiceMicCalibrationSession({
      inputDeviceId: inputDevice,
      isLoopbackDevice: false,
      vadSensitivity,
      onUpdate: setMeter,
    });
    calibrationRef.current = session;
    void session.start(micConsent).catch((error: unknown) => {
      session.stop();
      const failure = voiceFailureInputFromUnknown(error);
      recordClientDiagnostic({
        source: "voice_mic",
        code: "voice_mic_test_failed",
        ...(failure.code === undefined ? {} : { causeCode: failure.code }),
        ...(failure.summary === undefined ? {} : { summary: failure.summary }),
      });
      setFailureHint(resolveVoiceFailureHint(failure, labels));
    });
  };

  return (
    <>
      <div className="composer-actions">
        <button
          type="button"
          className="small-button"
          data-voice-mic-test-toggle
          aria-label={micTestLabel}
          disabled={pending || micConsent !== "accepted"}
          aria-pressed={meter.active}
          onClick={toggleMicTest}
        >
          {meter.active ? labels.voiceMicTestStop : labels.voiceMicTestStart}
        </button>
        {meter.hasSample && !meter.active && (
          <button
            type="button"
            className="small-button"
            data-voice-mic-loopback-play
            onClick={() => {
              void calibrationRef.current?.playLoopbackSample();
            }}
          >
            {labels.voiceMicLoopbackPlay}
          </button>
        )}
      </div>
      {failureHint !== null && (
        <p className="management-settings-hint voice-inline-error" role="alert" data-testid="voice-mic-failure-hint">
          {failureHint}
        </p>
      )}
      {meter.active && (
        <div className="voice-mic-meter" data-voice-mic-meter>
          <label htmlFor="voice-mic-level-bar">
            {labels.voiceMicLevelLabel}: {meter.levelPercent}% ({meter.dbfs} dBFS) —{" "}
            {meter.speaking ? labels.voiceMicVadActive : labels.voiceMicVadIdle}
          </label>
          <progress id="voice-mic-level-bar" max={100} value={meter.levelPercent} />
        </div>
      )}
    </>
  );
}

export function VoiceMicSettingsSection({
  voiceView,
  labels,
  onVoiceAction,
  openMicEnabled,
  onOpenMicToggle,
  onUpdateSettings,
}: Readonly<{
  voiceView: VoiceView;
  labels: ReturnType<typeof messages>;
  onVoiceAction: (action: VoiceMicAction, value?: string | null) => void;
  openMicEnabled?: boolean;
  onOpenMicToggle?: (enabled: boolean) => void;
  onUpdateSettings?: (patch: TavernVoiceSettingsPatchV1) => void;
}>): ReactElement {
  const ready = voiceView.kind === "ready" ? voiceView : null;
  const preference = ready?.preference;
  const micConsent = preference?.micConsent ?? "undecided";
  const micDisclosureVersion = preference?.micDisclosureVersion ?? null;
  const inputDevice = preference?.inputDevice ?? null;
  const inputDevices = ready?.devices?.inputDevices ?? [];
  const openMicOn = openMicEnabled === true;
  const openMicRefusal = micConsent === "accepted" ? null : labels.voiceOpenMicConsentRequired;
  const openMicLabel =
    openMicRefusal === null
      ? openMicOn
        ? labels.voiceOpenMicDisable
        : labels.voiceOpenMicEnable
      : `${labels.voiceOpenMic}: ${openMicRefusal}`;
  const toggleOpenMic = (): void => {
    if (micConsent !== "accepted") return;
    onOpenMicToggle?.(!openMicOn);
  };
  const selectInputDevice = (raw: string): void => {
    if (raw === "") {
      onVoiceAction("setInputDevice", null);
      return;
    }
    const device = inputDevices.find((candidate) => candidate.id === raw);
    if (device === undefined || device.isLoopback === true) return;
    onVoiceAction("setInputDevice", raw);
  };
  const bargeInEnabled = preference?.bargeInEnabled ?? true;
  const voiceHint = voiceFailureHintFromEntries(getClientDiagnostics(), labels);
  return (
    <section className="management-settings-section" aria-label={labels.voiceMicSettings} data-voice-mic-settings>
      <h2>{labels.voiceMicSettings}</h2>
      <p className="management-settings-hint">{labels.voiceMicDisclosure}</p>
      {voiceHint !== null && (
        <p
          className="management-settings-hint voice-inline-error"
          role="alert"
          data-testid="voice-mic-diagnostics-hint"
        >
          {voiceHint}
        </p>
      )}
      {voiceView.kind === "loading" && <p>{labels.loading}</p>}
      {voiceView.kind === "unavailable" && <p>{labels.voiceSettingsUnavailable}</p>}
      {voiceView.kind === "error" && <p>{labels.failure}</p>}
      {ready !== null && (
        <>
          <dl className="management-settings-details">
            <div>
              <dt>{labels.voiceMicConsent}</dt>
              <dd data-voice-mic-consent={micConsent}>{micConsentLabel(micConsent, labels)}</dd>
            </div>
            <div>
              <dt>{labels.voiceMicDisclosureVersion}</dt>
              <dd>{micDisclosureVersion ?? labels.voiceMicDisclosureUndisclosed}</dd>
            </div>
          </dl>
          <div className="composer-actions">
            <button
              type="button"
              className="small-button"
              onClick={() => onVoiceAction("acceptMicConsent")}
              disabled={ready.pending}
            >
              {labels.voiceMicAccept}
            </button>
            <button
              type="button"
              className="small-button"
              onClick={() => onVoiceAction("revokeMicConsent")}
              disabled={ready.pending}
            >
              {labels.voiceMicRevoke}
            </button>
          </div>
          <button
            type="button"
            className="small-button"
            data-voice-open-mic-toggle
            aria-label={openMicLabel}
            aria-pressed={openMicOn}
            title={openMicRefusal ?? undefined}
            disabled={ready.pending || micConsent !== "accepted"}
            onClick={toggleOpenMic}
          >
            {openMicOn ? labels.voiceOpenMicDisable : labels.voiceOpenMicEnable}
          </button>
          <div className="voice-device-selector">
            <label htmlFor="voice-input-device">{labels.voiceMicInputDevice}</label>
            <select
              id="voice-input-device"
              className="form-select"
              disabled={ready.pending}
              value={inputDevice ?? ""}
              onChange={(event) => selectInputDevice(event.target.value)}
            >
              <option value="">{labels.voiceDefaultInput}</option>
              {inputDevices.map((device) => {
                const loopback = device.isLoopback === true;
                return (
                  <option key={device.id} value={device.id} disabled={loopback}>
                    {device.name}
                    {loopback ? labels.voiceMicLoopbackUnsupported : ""}
                  </option>
                );
              })}
              {inputDevice !== null && !inputDevices.some((device) => device.id === inputDevice) && (
                <option key={inputDevice} value={inputDevice} disabled>
                  {labels.voiceMicPinnedInputUnlisted}
                </option>
              )}
            </select>
          </div>
          {onUpdateSettings !== undefined && preference !== undefined && (
            <>
              <VoiceMicCalibrationControls
                pending={ready.pending}
                micConsent={micConsent}
                inputDevice={inputDevice}
                inputDevices={inputDevices}
                vadSensitivity={preference.vadSensitivity ?? 0.5}
                labels={labels}
              />
              <div className="voice-vad-controls" data-voice-vad-controls>
                <div className="voice-device-selector">
                  <label htmlFor="voice-vad-mode">{labels.voiceVadMode}</label>
                  <select
                    id="voice-vad-mode"
                    className="form-select"
                    disabled={ready.pending}
                    value={preference.vadMode ?? "silero"}
                    onChange={(event) => onUpdateSettings({ vadMode: event.target.value === "rms" ? "rms" : "silero" })}
                  >
                    <option value="silero">{labels.voiceVadModeSilero}</option>
                    <option value="rms">{labels.voiceVadModeRms}</option>
                  </select>
                </div>
                <div className="voice-device-selector">
                  <label htmlFor="voice-vad-sensitivity">
                    {labels.voiceVadSensitivity}: {Math.round((preference.vadSensitivity ?? 0.5) * 100)}%
                  </label>
                  <input
                    id="voice-vad-sensitivity"
                    type="range"
                    className="voice-range"
                    min={5}
                    max={95}
                    step={1}
                    disabled={ready.pending}
                    value={Math.round((preference.vadSensitivity ?? 0.5) * 100)}
                    onChange={(event) => onUpdateSettings({ vadSensitivity: Number(event.target.value) / 100 })}
                  />
                </div>
                <div className="voice-device-selector">
                  <label htmlFor="voice-vad-hangover">{labels.voiceVadHangoverMs}</label>
                  <input
                    id="voice-vad-hangover"
                    type="number"
                    className="form-select"
                    min={100}
                    max={2000}
                    step={20}
                    disabled={ready.pending}
                    value={preference.vadHangoverMs ?? 320}
                    onChange={(event) => {
                      const value = Math.round(Number(event.target.value));
                      if (Number.isFinite(value) && value >= 100 && value <= 2000) {
                        onUpdateSettings({ vadHangoverMs: value });
                      }
                    }}
                  />
                </div>
                <label className="voice-toggle-row">
                  <input
                    type="checkbox"
                    className="voice-checkbox"
                    checked={bargeInEnabled}
                    disabled={ready.pending}
                    onChange={(event) => onUpdateSettings({ bargeInEnabled: event.target.checked })}
                  />
                  <span>{labels.voiceBargeInEnabled}</span>
                </label>
                {bargeInEnabled && (
                  <div className="voice-device-selector">
                    <label htmlFor="voice-barge-in-sensitivity">
                      {labels.voiceBargeInSensitivity}: {Math.round((preference.bargeInSensitivity ?? 0.5) * 100)}%
                    </label>
                    <input
                      id="voice-barge-in-sensitivity"
                      type="range"
                      className="voice-range"
                      min={0}
                      max={100}
                      step={5}
                      disabled={ready.pending}
                      value={Math.round((preference.bargeInSensitivity ?? 0.5) * 100)}
                      onChange={(event) => onUpdateSettings({ bargeInSensitivity: Number(event.target.value) / 100 })}
                    />
                  </div>
                )}
                <div className="voice-device-selector">
                  <label htmlFor="voice-asr-locale">{labels.voiceAsrLocale}</label>
                  <select
                    id="voice-asr-locale"
                    className="form-select"
                    disabled={ready.pending}
                    value={preference.asrLocale ?? "auto"}
                    onChange={(event) =>
                      onUpdateSettings({ asrLocale: event.target.value === "auto" ? null : event.target.value })
                    }
                  >
                    <option value="auto">{labels.voiceAsrLocaleAuto}</option>
                    <option value="zh-CN">{labels.languageChinese}</option>
                    <option value="en-US">{labels.languageEnglish}</option>
                  </select>
                </div>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}
