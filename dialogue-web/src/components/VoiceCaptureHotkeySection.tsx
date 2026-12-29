import { type KeyboardEvent, type ReactElement, useState } from "react";
import type { messages } from "../i18n";
import type { TavernVoicePreferenceV1, TavernVoiceSettingsPatchV1 } from "../management-pipeline-api";

export const DEFAULT_PTT_HOTKEY = "Ctrl+Shift+Space";
export const PTT_HOTKEY_PATTERN = /^(?:Ctrl\+|Alt\+|Shift\+|Win\+){0,4}(?:F(?:1[0-9]|2[0-4]|[1-9])|Space|[A-Z0-9])$/;

const RESERVED_SINGLE_KEYS = new Set(["F4"]);
const MODIFIER_KEYS = new Set(["Control", "Alt", "Shift", "Meta"]);

export type HotkeyValidationResult =
  | Readonly<{ ok: true; hotkey: string }>
  | Readonly<{ ok: false; reason: "empty" | "single_printable" | "reserved" | "invalid" }>;

export function validatePttHotkey(raw: string): HotkeyValidationResult {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return Object.freeze({ ok: false, reason: "empty" });
  if (trimmed.length > 48 || !PTT_HOTKEY_PATTERN.test(trimmed)) return Object.freeze({ ok: false, reason: "invalid" });
  if (trimmed === "Alt+F4" || RESERVED_SINGLE_KEYS.has(trimmed))
    return Object.freeze({ ok: false, reason: "reserved" });
  const parts = trimmed.split("+");
  const key = parts[parts.length - 1]!;
  const hasSafeMod = parts.includes("Ctrl") || parts.includes("Alt") || parts.includes("Win");
  const isFunctionKey = /^F(?:1[0-9]|2[0-4]|[1-9])$/.test(key);
  if (!hasSafeMod && !isFunctionKey) return Object.freeze({ ok: false, reason: "single_printable" });
  if (!hasSafeMod && /^F(?:1[3-9]|2[0-4])$/.test(key)) return Object.freeze({ ok: false, reason: "reserved" });
  return Object.freeze({ ok: true, hotkey: trimmed });
}

export function formatHotkeyFromKeyboardEvent(
  event: Pick<KeyboardEvent, "key" | "ctrlKey" | "altKey" | "metaKey" | "shiftKey">,
): string | null {
  if (MODIFIER_KEYS.has(event.key)) return null;
  let keyToken: string;
  if (event.key === " " || event.key === "Spacebar") {
    keyToken = "Space";
  } else if (/^F(?:1[0-9]|2[0-4]|[1-9])$/i.test(event.key)) {
    keyToken = event.key.toUpperCase();
  } else if (/^[a-zA-Z0-9]$/.test(event.key)) {
    keyToken = event.key.toUpperCase();
  } else {
    return null;
  }
  const parts: string[] = [];
  if (event.ctrlKey) parts.push("Ctrl");
  if (event.altKey) parts.push("Alt");
  if (event.metaKey) parts.push("Win");
  if (event.shiftKey) parts.push("Shift");
  parts.push(keyToken);
  return parts.join("+");
}

function hotkeyErrorMessage(
  reason: Exclude<HotkeyValidationResult, { ok: true }>["reason"],
  labels: ReturnType<typeof messages>,
): string {
  if (reason === "reserved") return labels.voiceHotkeyErrorReserved;
  if (reason === "single_printable") return labels.voiceHotkeyErrorModifierRequired;
  return labels.voiceHotkeyErrorInvalid;
}

export function VoiceCaptureHotkeySection({
  preference,
  pending,
  openMicEnabled,
  onOpenMicToggle,
  onUpdateSettings,
  labels,
}: Readonly<{
  preference: TavernVoicePreferenceV1;
  pending: boolean;
  openMicEnabled: boolean;
  onOpenMicToggle?: (enabled: boolean) => void;
  onUpdateSettings?: (patch: TavernVoiceSettingsPatchV1) => void;
  labels: ReturnType<typeof messages>;
}>): ReactElement {
  const [recording, setRecording] = useState(false);
  const [hotkeyError, setHotkeyError] = useState<string | null>(null);
  const micAccepted = preference.micConsent === "accepted";
  const currentHotkey = preference.pttHotkey ?? DEFAULT_PTT_HOTKEY;
  const deliveryMode = preference.transcriptDeliveryMode ?? "auto_submit";

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (!recording) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") {
      setRecording(false);
      setHotkeyError(null);
      return;
    }
    const candidate = formatHotkeyFromKeyboardEvent(event);
    if (candidate === null) return;
    const verdict = validatePttHotkey(candidate);
    if (!verdict.ok) {
      setHotkeyError(hotkeyErrorMessage(verdict.reason, labels));
      return;
    }
    setRecording(false);
    setHotkeyError(null);
    onUpdateSettings?.({ pttHotkey: verdict.hotkey === DEFAULT_PTT_HOTKEY ? null : verdict.hotkey });
  };

  return (
    <section className="management-settings-section voice-settings-group" data-voice-capture-group>
      <h3>{labels.voiceGroupCapture}</h3>
      <div className="voice-device-selector">
        <label htmlFor="voice-capture-mode">{labels.voiceCaptureMode}</label>
        <select
          id="voice-capture-mode"
          className="form-select"
          disabled={pending}
          value={openMicEnabled ? "open" : "ptt"}
          onChange={(event) => {
            const wantOpen = event.target.value === "open";
            if (wantOpen && !micAccepted) return;
            onOpenMicToggle?.(wantOpen);
          }}
        >
          <option value="ptt">{labels.voiceCaptureModePtt}</option>
          <option value="open" disabled={!micAccepted}>
            {labels.voiceCaptureModeOpen}
            {!micAccepted ? ` (${labels.voiceOpenMicConsentRequired})` : ""}
          </option>
        </select>
        <p className="management-settings-hint">{labels.voiceCaptureWinmmHint}</p>
      </div>

      {onUpdateSettings !== undefined && (
        <>
          <div className="voice-hotkey-row">
            <span className="voice-field-label">{labels.voicePttHotkey}</span>
            <div className="composer-actions">
              <button
                type="button"
                className="small-button"
                data-voice-hotkey-record
                aria-pressed={recording}
                disabled={pending}
                onClick={() => {
                  setHotkeyError(null);
                  setRecording((prev) => !prev);
                }}
                onKeyDown={handleKeyDown}
              >
                {recording ? labels.voiceHotkeyRecording : `${labels.voiceHotkeyRecord} (${currentHotkey})`}
              </button>
              {preference.pttHotkey !== null && preference.pttHotkey !== undefined && (
                <button
                  type="button"
                  className="small-button"
                  data-voice-hotkey-reset
                  disabled={pending}
                  onClick={() => {
                    setRecording(false);
                    setHotkeyError(null);
                    onUpdateSettings({ pttHotkey: null });
                  }}
                >
                  {labels.voiceHotkeyReset}
                </button>
              )}
            </div>
            {hotkeyError !== null && (
              <p className="management-settings-hint voice-inline-error" role="alert" data-voice-hotkey-error>
                {hotkeyError}
              </p>
            )}
          </div>

          <div className="voice-device-selector">
            <label htmlFor="voice-delivery-mode">{labels.voiceDeliveryMode}</label>
            <select
              id="voice-delivery-mode"
              className="form-select"
              disabled={pending}
              value={deliveryMode}
              onChange={(event) =>
                onUpdateSettings({
                  transcriptDeliveryMode: event.target.value === "manual_confirm" ? "manual_confirm" : "auto_submit",
                })
              }
            >
              <option value="auto_submit">{labels.voiceDeliveryAutoSubmit}</option>
              <option value="manual_confirm">{labels.voiceDeliveryManualConfirm}</option>
            </select>
            <p className="management-settings-hint">{labels.voiceTypingProtectionHint}</p>
          </div>
        </>
      )}
    </section>
  );
}
