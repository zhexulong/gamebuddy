import { type Dispatch, type MutableRefObject, type SetStateAction, useEffect, useState } from "react";
import { recordClientDiagnostic } from "../client-diagnostics";
import { problemTextWithCode } from "../composed-problem-view";
import type { Messages } from "../i18n";
import {
  TavernProblemError,
  TavernProtocolError,
  type ManagementPipelineApi,
  type TavernVoicePreferenceV1,
  type TavernVoiceProviderProbeOutcomeV1,
  type TavernVoiceProviderUpdateCommandV1,
  type TavernVoiceSettingsPatchV1,
} from "../management-pipeline-api";
import { playVoiceTestSample } from "../voice-playback-bridge";
import { applyVoicePreferenceRevocation } from "../voice-runtime-registry";
import type { VoiceView } from "./management-panels";
import { type VoicePreferenceAction, voicePreferenceCommand } from "./VoiceMicSettingsSection";
import type { VoiceProvidersView } from "./VoiceProvidersSettingsSection";

function fieldOf(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  return (value as Record<string, unknown>)[key];
}

function stringField(value: unknown, key: string): string | undefined {
  const raw = fieldOf(value, key);
  return typeof raw === "string" && raw.trim().length > 0 ? raw : undefined;
}

function numberField(value: unknown, key: string): number | undefined {
  const raw = fieldOf(value, key);
  return typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;
}

function errorMessage(error: unknown): string | undefined {
  if (typeof error === "string" && error.length > 0) return error;
  if (error instanceof TavernProblemError) return error.title;
  if (error instanceof Error) return error.message.length > 0 ? error.message : error.name;
  return stringField(error, "message");
}

function voiceProviderReadFailure(error: unknown): Readonly<{
  unavailable: boolean;
  code: string;
  causeCode?: string;
  requestId?: string;
  status?: number;
  summary?: string;
}> {
  const problemCode = error instanceof TavernProblemError ? error.code : stringField(error, "code");
  const status = error instanceof TavernProblemError ? error.status : numberField(error, "status");
  const requestId = error instanceof TavernProblemError ? error.requestId : stringField(error, "requestId");
  const causeCode =
    stringField(error, "causeCode") ??
    stringField(error, "reason") ??
    problemCode ??
    (error instanceof TavernProtocolError
      ? "tavern_protocol_error"
      : error instanceof TypeError
        ? "network_error"
        : undefined);
  const unavailable = problemCode === "profile_operation_unavailable" && (status === undefined || status === 404);
  const summary = errorMessage(error);
  return {
    unavailable,
    code: unavailable ? "voice_providers_unavailable" : "voice_providers_read_failed",
    ...(causeCode === undefined ? {} : { causeCode }),
    ...(requestId === undefined ? {} : { requestId }),
    ...(status === undefined ? {} : { status }),
    ...(summary === undefined ? {} : { summary }),
  };
}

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
      .catch((error: unknown) => {
        const failure = voiceProviderReadFailure(error);
        recordClientDiagnostic({
          source: "voice_providers",
          code: failure.code,
          ...(failure.causeCode === undefined ? {} : { causeCode: failure.causeCode }),
          ...(failure.requestId === undefined ? {} : { requestId: failure.requestId }),
          ...(failure.status === undefined ? {} : { status: failure.status }),
          ...(failure.summary === undefined ? {} : { summary: failure.summary }),
        });
        if (active)
          setProvidersView(
            failure.unavailable
              ? { kind: "unavailable" }
              : {
                  kind: "error",
                  ...(failure.causeCode === undefined ? {} : { failureCode: failure.causeCode }),
                  ...(failure.status === undefined ? {} : { failureStatus: failure.status }),
                },
          );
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
    } catch (error) {
      const failure = voiceProviderReadFailure(error);
      recordClientDiagnostic({
        source: "voice_providers",
        code: `voice_provider_test_failed:${failure.code}`,
        ...(failure.causeCode === undefined ? {} : { causeCode: failure.causeCode }),
        ...(failure.requestId === undefined ? {} : { requestId: failure.requestId }),
        ...(failure.status === undefined ? {} : { status: failure.status }),
        ...(failure.summary === undefined ? {} : { summary: failure.summary }),
      });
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
