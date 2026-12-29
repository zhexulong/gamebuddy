import type { ReactElement } from "react";
import type { messages } from "../i18n";
import type {
  TavernVoiceProviderProbeOutcomeV1,
  TavernVoiceProviderUpdateCommandV1,
  TavernVoiceSettingsPatchV1,
} from "../management-pipeline-api";
import type { VoiceView } from "./management-panels";
import { VoiceCaptureHotkeySection } from "./VoiceCaptureHotkeySection";
import type { VoiceMicAction } from "./VoiceMicSettingsSection";
import { VoicePlayoutSettingsSection } from "./VoicePlayoutSettingsSection";
import { VoiceProvidersSettingsSection, type VoiceProvidersView } from "./VoiceProvidersSettingsSection";

export type VoiceSettingsExtendedProps = Readonly<{
  onMicAction: (action: VoiceMicAction, value?: string | null) => void;
  openMicEnabled?: boolean;
  onOpenMicToggle?: (enabled: boolean) => void;
  onUpdateSettings?: (patch: TavernVoiceSettingsPatchV1) => void;
  onTestVoice?: (options: Readonly<{ volume: number; pitch: number }>) => void;
  providersView?: VoiceProvidersView;
  onSaveProviders?: (command: TavernVoiceProviderUpdateCommandV1) => void;
  onTestProvider?: (target: "tts" | "stt") => Promise<TavernVoiceProviderProbeOutcomeV1 | null>;
}>;

export type VoiceSettingsPanelProps = Readonly<{
  voiceView: VoiceView;
  labels: ReturnType<typeof messages>;
  onAccept: () => void;
  onRevoke: () => void;
  onSelectDevice: (deviceId: string | null) => void;
  onSelectPersona: (persona: string | null) => void;
}> &
  VoiceSettingsExtendedProps;

export function VoiceSettingsExtendedSections({
  voiceView,
  labels,
  onMicAction,
  openMicEnabled,
  onOpenMicToggle,
  onUpdateSettings,
  onTestVoice,
  providersView,
  onSaveProviders,
  onTestProvider,
}: Readonly<{ voiceView: Extract<VoiceView, { kind: "ready" }>; labels: ReturnType<typeof messages> }> &
  VoiceSettingsExtendedProps): ReactElement {
  return (
    <>
      {onUpdateSettings !== undefined && (
        <VoicePlayoutSettingsSection
          preference={voiceView.preference}
          pending={voiceView.pending}
          labels={labels}
          onUpdateSettings={onUpdateSettings}
          onTestVoice={onTestVoice}
        />
      )}
      <VoiceCaptureHotkeySection
        preference={voiceView.preference}
        pending={voiceView.pending}
        openMicEnabled={openMicEnabled === true}
        onOpenMicToggle={onOpenMicToggle}
        onUpdateSettings={onUpdateSettings}
        labels={labels}
      />
      {providersView !== undefined && (
        <VoiceProvidersSettingsSection
          providersView={providersView}
          labels={labels}
          onSaveProviders={onSaveProviders}
          onTestProvider={onTestProvider}
        />
      )}
    </>
  );
}
