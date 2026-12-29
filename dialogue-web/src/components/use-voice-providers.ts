import { type Dispatch, type MutableRefObject, type SetStateAction, useEffect, useState } from "react";
import { problemTextWithCode } from "../composed-problem-view";
import type { Messages } from "../i18n";
import type {
  ManagementPipelineApi,
  TavernVoicePreferenceV1,
  TavernVoiceProviderProbeOutcomeV1,
  TavernVoiceProviderUpdateCommandV1,
  TavernVoiceSettingsPatchV1,
} from "../management-pipeline-api";
import { playVoiceTestSample } from "../voice-playback-bridge";
import { applyVoicePreferenceRevocation } from "../voice-runtime-registry";
import type { VoiceView } from "./management-panels";
import { type VoicePreferenceAction, voicePreferenceCommand } from "./VoiceMicSettingsSection";
import type { VoiceProvidersView } from "./VoiceProvidersSettingsSection";

export function useVoiceSettingsController(
  options: Readonly<{
    api: ManagementPipelineApi;
    csrfToken: string;
    labels: Messages;
    report: (notice: Readonly<{ kind: "success" | "failure"; text: string }>) => void;
    settingsReads: number;
    settingsRevisionRef: MutableRefObject<number>;
    adoptRevision: (revision: number) => void;
    voiceView: VoiceView;
    setVoiceView: Dispatch<SetStateAction<VoiceView>>;
    onRevocation: (preference: TavernVoicePreferenceV1) => void;
  }>,
) {
  const {
    api,
    csrfToken,
    labels,
    report,
    settingsReads,
    settingsRevisionRef,
    adoptRevision,
    voiceView,
    setVoiceView,
    onRevocation,
  } = options;
  const [providersView, setProvidersView] = useState<VoiceProvidersView>({ kind: "unavailable" });

  useEffect(() => {
    let active = true;
    if (typeof api.readVoiceProviders !== "function") {
      setProvidersView({ kind: "unavailable" });
      return;
    }
    void api
      .readVoiceProviders()
      .then((providerState) => {
        if (active) setProvidersView({ kind: "ready", state: providerState, pending: false });
      })
      .catch(() => {
        if (active) setProvidersView({ kind: "unavailable" });
      });
    return () => {
      active = false;
    };
  }, [api, settingsReads]);

  const mutateVoice = (
    action: VoicePreferenceAction,
    value: string | null | TavernVoiceSettingsPatchV1 = null,
  ): void => {
    if (voiceView.kind !== "ready" || voiceView.pending) return;
    const voice = voiceView;
    const command = voicePreferenceCommand(action, settingsRevisionRef.current, value);
    setVoiceView({ ...voice, pending: true });
    void (async () => {
      try {
        const preference = await api.updateVoicePreference(command, csrfToken);
        applyVoicePreferenceRevocation(preference);
        onRevocation(preference);
        adoptRevision(preference.revision);
        setVoiceView({ kind: "ready", preference, devices: voice.devices, pending: false });
        report({ kind: "success", text: labels.success });
      } catch (error) {
        try {
          const preference = await api.readVoicePreference();
          applyVoicePreferenceRevocation(preference);
          onRevocation(preference);
          adoptRevision(preference.revision);
          setVoiceView({ kind: "ready", preference, devices: voice.devices, pending: false });
        } catch {
          setVoiceView({ kind: "error" });
        }
        report({ kind: "failure", text: problemTextWithCode(labels.failure, error, labels) });
      }
    })();
  };

  const saveProviders = (command: TavernVoiceProviderUpdateCommandV1): void => {
    if (providersView.kind !== "ready" || providersView.pending || api.updateVoiceProviders === undefined) return;
    const current = providersView;
    setProvidersView({ ...current, pending: true });
    void api
      .updateVoiceProviders(command, csrfToken)
      .then((next) => {
        setProvidersView({ kind: "ready", state: next, pending: false });
        report({ kind: "success", text: labels.success });
      })
      .catch((error) => {
        setProvidersView({ ...current, pending: false });
        report({ kind: "failure", text: problemTextWithCode(labels.failure, error, labels) });
      });
  };

  const testProvider = async (target: "tts" | "stt"): Promise<TavernVoiceProviderProbeOutcomeV1 | null> => {
    if (providersView.kind !== "ready" || api.testVoiceProvider === undefined) return null;
    try {
      return (await api.testVoiceProvider(providersView.state.revision, target, csrfToken)).outcome;
    } catch {
      return null;
    }
  };

  return {
    mutateVoice,
    voiceExtProps: {
      onUpdateSettings: (patch: TavernVoiceSettingsPatchV1) => mutateVoice("setVoiceSettings", patch),
      onTestVoice: (opts: Readonly<{ volume: number; pitch: number }>) => void playVoiceTestSample(opts),
      providersView,
      onSaveProviders: saveProviders,
      onTestProvider: testProvider,
    },
  };
}
