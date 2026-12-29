import type { ReactElement } from "react";
import type { messages } from "../i18n";
import type { PlayerPreferenceConsentState } from "../player-preference-consent-states.generated";
import type { TavernVoicePreferenceConsentCommandV1 } from "../management-pipeline-api";
import type { VoiceView } from "./management-panels";

export type VoicePreferenceAction =
  | "accept"
  | "revoke"
  | "setOutputDevice"
  | "setInputDevice"
  | "acceptMicConsent"
  | "revokeMicConsent"
  | "setPersona";

export type VoiceMicAction = "acceptMicConsent" | "revokeMicConsent" | "setInputDevice";

export function voicePreferenceCommand(
  action: VoicePreferenceAction,
  expectedRevision: number,
  value: string | null = null,
): TavernVoicePreferenceConsentCommandV1 {
  if (action === "accept") {
    return { action, expectedRevision, disclosureVersion: "mimo-cloud-tts-v1" };
  }
  if (action === "acceptMicConsent") {
    return { action, expectedRevision, disclosureVersion: "mic-open-v1" };
  }
  if (action === "setOutputDevice") {
    return { action, expectedRevision, outputDevice: value };
  }
  if (action === "setInputDevice") {
    return { action, expectedRevision, inputDevice: value };
  }
  if (action === "setPersona") {
    return { action, expectedRevision, persona: value };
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

export function VoiceMicSettingsSection({
  voiceView,
  labels,
  onVoiceAction,
  openMicEnabled,
  onOpenMicToggle,
}: Readonly<{
  voiceView: VoiceView;
  labels: ReturnType<typeof messages>;
  onVoiceAction: (action: VoiceMicAction, value?: string | null) => void;
  openMicEnabled?: boolean;
  onOpenMicToggle?: (enabled: boolean) => void;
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
  return (
    <section className="management-settings-section" aria-label={labels.voiceMicSettings} data-voice-mic-settings>
      <h2>{labels.voiceMicSettings}</h2>
      <p className="management-settings-hint">{labels.voiceMicDisclosure}</p>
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
        </>
      )}
    </section>
  );
}
