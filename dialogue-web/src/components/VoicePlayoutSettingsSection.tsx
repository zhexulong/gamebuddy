import type { ReactElement } from "react";
import type { messages } from "../i18n";
import type { TavernVoicePreferenceV1, TavernVoiceSettingsPatchV1 } from "../management-pipeline-api";

export function VoicePlayoutSettingsSection({
  preference,
  pending,
  labels,
  onUpdateSettings,
  onTestVoice,
}: Readonly<{
  preference: TavernVoicePreferenceV1;
  pending: boolean;
  labels: ReturnType<typeof messages>;
  onUpdateSettings: (patch: TavernVoiceSettingsPatchV1) => void;
  onTestVoice?: (options: Readonly<{ volume: number; pitch: number }>) => void;
}>): ReactElement {
  return (
    <section className="management-settings-section voice-settings-group" data-voice-playout-group>
      <h3>{labels.voiceGroupPlayout}</h3>
      <div className="voice-device-selector">
        <label htmlFor="voice-output-volume">
          {labels.voiceOutputVolume}: {Math.round((preference.outputVolume ?? 1) * 100)}%
        </label>
        <input
          id="voice-output-volume"
          type="range"
          className="voice-range"
          min={0}
          max={100}
          step={5}
          disabled={pending}
          value={Math.round((preference.outputVolume ?? 1) * 100)}
          onChange={(event) => onUpdateSettings({ outputVolume: Number(event.target.value) / 100 })}
        />
      </div>
      <div className="voice-device-selector">
        <label htmlFor="voice-speech-speed">
          {labels.voiceSpeechSpeed}: {(preference.speechSpeed ?? 1).toFixed(2)}x
        </label>
        <input
          id="voice-speech-speed"
          type="range"
          className="voice-range"
          min={50}
          max={200}
          step={5}
          disabled={pending}
          value={Math.round((preference.speechSpeed ?? 1) * 100)}
          onChange={(event) => onUpdateSettings({ speechSpeed: Number(event.target.value) / 100 })}
        />
      </div>
      <div className="voice-device-selector">
        <label htmlFor="voice-speech-pitch">
          {labels.voiceSpeechPitch}: {(preference.speechPitch ?? 1).toFixed(2)}x
        </label>
        <input
          id="voice-speech-pitch"
          type="range"
          className="voice-range"
          min={50}
          max={200}
          step={5}
          disabled={pending}
          value={Math.round((preference.speechPitch ?? 1) * 100)}
          onChange={(event) => onUpdateSettings({ speechPitch: Number(event.target.value) / 100 })}
        />
      </div>
      <div className="composer-actions">
        <button
          type="button"
          className="small-button"
          data-voice-test-output
          onClick={() =>
            onTestVoice?.({
              volume: preference.outputVolume ?? 1,
              pitch: preference.speechPitch ?? 1,
            })
          }
        >
          {labels.voiceTestOutput}
        </button>
      </div>
      <label className="voice-toggle-row">
        <input
          type="checkbox"
          className="voice-checkbox"
          checked={preference.stripActionBeats ?? true}
          disabled={pending}
          onChange={(event) => onUpdateSettings({ stripActionBeats: event.target.checked })}
        />
        <span>{labels.voiceStripActionBeats}</span>
      </label>
      <label className="voice-toggle-row">
        <input
          type="checkbox"
          className="voice-checkbox"
          checked={preference.gameSurfaceTtsEnabled ?? true}
          disabled={pending}
          onChange={(event) => onUpdateSettings({ gameSurfaceTtsEnabled: event.target.checked })}
        />
        <span>{labels.voiceGameSurfaceTts}</span>
      </label>
    </section>
  );
}
