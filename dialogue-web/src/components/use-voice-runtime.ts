import { useCallback, useEffect, useRef, useState } from "react";
import { recordClientDiagnostic } from "../client-diagnostics";
import { voiceFailureHintKind, voiceFailureInputFromUnknown } from "../voice-failure-hints";
import { createVoicePlaybackTransport } from "../voice-playback-api";
import { VoicePlaybackClient } from "../voice-playback-bridge";
import { OpenMicController, type OpenMicControllerOptions } from "../voice-open-mic";
import { registerOpenMicDisarm, stopMicrophoneTracks } from "../voice-runtime-registry";
import type { VoiceView } from "./management-panels";

export type VoiceRuntimeLabels = Readonly<{
  voiceOpenMicConsentRequired: string;
  voiceFailureHintRateLimited?: string;
  voiceFailureHintCaptureStartFailed?: string;
  voiceFailureHintLoopbackRejected?: string;
}>;

export type VoiceRuntimeNotice = Readonly<{ kind: "failure"; text: string }>;

export type VoiceRuntimeNoticeReporter = (notice: VoiceRuntimeNotice) => void;

export type VoiceRuntimePreference = Readonly<{
  micConsent?: string | null;
  consent?: string | null;
  inputDevice?: string | null;
}>;

export type VoiceRuntimeVoiceView =
  | Readonly<{ kind: "loading" }>
  | Readonly<{ kind: "unavailable" }>
  | Readonly<{ kind: "error" }>
  | Readonly<{ kind: "ready"; preference: VoiceRuntimePreference }>;

export type VoiceRuntimeOpenMicController = Readonly<{
  readonly enabled?: boolean;
  enable(): Promise<void>;
  disable(): void;
  setMicConsent?(consent: string | undefined): void;
}>;

export type VoiceRuntimePlaybackClient = Readonly<{
  readonly activeSessionCount?: number;
  stopAll(): unknown;
}>;

export type VoiceRuntimeOpenMicControllerFactory = (options: OpenMicControllerOptions) => VoiceRuntimeOpenMicController;

export type VoiceRuntimePlaybackClientFactory = (
  options: Readonly<{ csrfToken: () => string }>,
) => VoiceRuntimePlaybackClient;

export type VoiceRuntimeBindingOptions = Readonly<{
  labels: VoiceRuntimeLabels;
  csrfToken?: string;
  reportNotice?: VoiceRuntimeNoticeReporter;
  createOpenMicController?: VoiceRuntimeOpenMicControllerFactory;
  createPlaybackClient?: VoiceRuntimePlaybackClientFactory;
  openMicControllerOptions?: Partial<OpenMicControllerOptions>;
  onOpenMicEnabledChange?: (enabled: boolean) => void;
}>;

export type VoiceRuntimeBinding = Readonly<{
  readonly openMicEnabled: boolean;
  setCsrfToken(csrfToken: string): void;
  setLabels(labels: VoiceRuntimeLabels): void;
  setVoiceView(voiceView: VoiceRuntimeVoiceView): void;
  onOpenMicToggle(next: boolean): Promise<void>;
  handlePreferenceRevocation(
    preference: Readonly<{ micConsent?: string | null; consent?: string | null }> | null | undefined,
  ): boolean;
  dispose(): void;
}>;

function defaultCreateOpenMicController(options: OpenMicControllerOptions): VoiceRuntimeOpenMicController {
  return new OpenMicController(options);
}

function defaultCreatePlaybackClient(options: Readonly<{ csrfToken: () => string }>): VoiceRuntimePlaybackClient {
  const fetchLike = (globalThis as unknown as { fetch?: unknown }).fetch;
  if (typeof navigator === "undefined" || typeof fetchLike !== "function") {
    return Object.freeze({ stopAll: () => 0 });
  }
  return new VoicePlaybackClient({
    transport: createVoicePlaybackTransport(fetchLike as typeof fetch),
    csrfToken: options.csrfToken,
  });
}

function isVoiceViewReady(
  voiceView: VoiceRuntimeVoiceView,
): voiceView is Extract<VoiceRuntimeVoiceView, { kind: "ready" }> {
  return voiceView.kind === "ready";
}

function inputDeviceOf(voiceView: VoiceRuntimeVoiceView): string | null {
  if (!isVoiceViewReady(voiceView)) return null;
  return voiceView.preference.inputDevice ?? null;
}

function micConsentOf(voiceView: VoiceRuntimeVoiceView): string {
  if (!isVoiceViewReady(voiceView)) return "undecided";
  return voiceView.preference.micConsent ?? "undecided";
}

function isRevocationPreference(
  preference: Readonly<{ micConsent?: string | null; consent?: string | null }>,
): boolean {
  return preference.micConsent !== "accepted" || preference.consent === "revoked";
}

export function createVoiceRuntimeBinding(options: VoiceRuntimeBindingOptions): VoiceRuntimeBinding {
  let labels = options.labels;
  let currentCsrfToken = options.csrfToken ?? "";
  let latestVoiceView: VoiceRuntimeVoiceView = { kind: "loading" };
  let openMicEnabled = false;
  let controller: VoiceRuntimeOpenMicController | undefined;
  let controllerInputDevice: string | null = null;
  let playbackClient: VoiceRuntimePlaybackClient | undefined;
  let unregisterDisarm: (() => void) | undefined;
  let armGeneration = 0;
  let pendingArmToken: number | null = null;
  let disposed = false;

  const notifyOpenMic = (next: boolean): void => {
    if (openMicEnabled === next) return;
    openMicEnabled = next;
    options.onOpenMicEnabledChange?.(next);
  };

  const reportFailure = (error?: unknown): void => {
    if (error !== undefined) {
      const failure = voiceFailureInputFromUnknown(error);
      const kind = voiceFailureHintKind(failure);
      const hint =
        kind === "rate_limited"
          ? labels.voiceFailureHintRateLimited
          : kind === "loopback_rejected"
            ? labels.voiceFailureHintLoopbackRejected
            : kind === "capture_start_failed"
              ? labels.voiceFailureHintCaptureStartFailed
              : undefined;
      recordClientDiagnostic({
        source: "voice_capture",
        code: "open_mic_enable_failed",
        ...(failure.code === undefined ? {} : { causeCode: failure.code }),
        ...(failure.summary === undefined ? {} : { summary: failure.summary }),
      });
      options.reportNotice?.({ kind: "failure", text: hint ?? labels.voiceOpenMicConsentRequired });
      return;
    }
    options.reportNotice?.({ kind: "failure", text: labels.voiceOpenMicConsentRequired });
  };

  const handleDisarm = (): void => {
    unregisterDisarm = undefined;
    armGeneration += 1;
    pendingArmToken = null;
    const activeController = controller;
    if (activeController !== undefined) {
      try {
        activeController.disable();
      } catch {
        // A controller that refused disable is already disarmed in the registry.
      }
    }
    if (playbackClient !== undefined) {
      try {
        playbackClient.stopAll();
      } catch {
        // The disarm acknowledgement still reports the registry's stopped tracks.
      }
    }
    stopMicrophoneTracks();
    notifyOpenMic(false);
  };

  const ensureDisarmRegistered = (): void => {
    if (disposed || unregisterDisarm !== undefined) return;
    unregisterDisarm = registerOpenMicDisarm(handleDisarm);
  };

  const ensurePlaybackClient = (): VoiceRuntimePlaybackClient => {
    if (playbackClient === undefined) {
      const factory = options.createPlaybackClient ?? defaultCreatePlaybackClient;
      playbackClient = factory({ csrfToken: () => currentCsrfToken });
    }
    return playbackClient;
  };

  const ensureController = (voiceView: VoiceRuntimeVoiceView): VoiceRuntimeOpenMicController => {
    ensureDisarmRegistered();
    const playback = ensurePlaybackClient();
    const inputDevice = inputDeviceOf(voiceView);
    if (controller !== undefined && controllerInputDevice !== inputDevice) {
      try {
        controller.disable();
      } catch {
        // Replacing the capture device still drops the previous controller from use.
      }
      controller = undefined;
    }
    if (controller === undefined) {
      const factory = options.createOpenMicController ?? defaultCreateOpenMicController;
      controller = factory({
        ...(options.openMicControllerOptions ?? {}),
        micConsent: micConsentOf(voiceView),
        mode: options.openMicControllerOptions?.mode ?? "open",
        inputDeviceId: inputDevice,
        playback,
      });
      controllerInputDevice = inputDevice;
    }
    return controller;
  };

  const revokeActiveRuntime = (forceTracks: boolean, consentOverride?: string | undefined): void => {
    const wasArmed = openMicEnabled || pendingArmToken !== null || controller?.enabled === true;
    armGeneration += 1;
    pendingArmToken = null;
    const activeController = controller;
    if (activeController !== undefined) {
      const nextConsent =
        consentOverride ?? (latestVoiceView.kind === "ready" ? micConsentOf(latestVoiceView) : undefined);
      try {
        activeController.setMicConsent?.(nextConsent);
      } catch {
        // Disarm below remains the authority even when consent propagation throws.
      }
      try {
        activeController.disable();
      } catch {
        // The registry has already stopped every registered capture resource.
      }
    }
    if (forceTracks || wasArmed) stopMicrophoneTracks();
    if (playbackClient !== undefined) {
      try {
        playbackClient.stopAll();
      } catch {
        // Revocation still leaves the microphone disarmed when playback is already closed.
      }
    }
    notifyOpenMic(false);
  };

  ensureDisarmRegistered();

  return Object.freeze({
    get openMicEnabled(): boolean {
      return openMicEnabled;
    },
    setCsrfToken(csrfToken: string): void {
      currentCsrfToken = csrfToken;
    },
    setLabels(nextLabels: VoiceRuntimeLabels): void {
      labels = nextLabels;
    },
    setVoiceView(voiceView: VoiceRuntimeVoiceView): void {
      latestVoiceView = voiceView;
      if (
        isVoiceViewReady(voiceView) &&
        (voiceView.preference.micConsent !== "accepted" || voiceView.preference.consent === "revoked")
      ) {
        const wasArmed = openMicEnabled || pendingArmToken !== null || controller?.enabled === true;
        const hasPlayback = playbackClient !== undefined;
        if (wasArmed || hasPlayback) {
          revokeActiveRuntime(wasArmed, micConsentOf(voiceView));
        }
      }
    },
    async onOpenMicToggle(next: boolean): Promise<void> {
      if (disposed) return;
      if (!next) {
        armGeneration += 1;
        pendingArmToken = null;
        const activeController = controller;
        if (activeController !== undefined) {
          try {
            activeController.disable();
          } catch {
            // Disabling an already-gone controller still leaves every track stopped below.
          }
        }
        stopMicrophoneTracks();
        notifyOpenMic(false);
        return;
      }
      const voiceView = latestVoiceView;
      if (
        !isVoiceViewReady(voiceView) ||
        voiceView.preference.micConsent !== "accepted" ||
        voiceView.preference.consent === "revoked"
      ) {
        notifyOpenMic(false);
        reportFailure();
        return;
      }
      const token = ++armGeneration;
      pendingArmToken = token;
      let activeController: VoiceRuntimeOpenMicController;
      try {
        activeController = ensureController(voiceView);
      } catch (error) {
        pendingArmToken = null;
        notifyOpenMic(false);
        reportFailure(error);
        return;
      }
      try {
        activeController.setMicConsent?.("accepted");
        notifyOpenMic(true);
        await activeController.enable();
      } catch (error) {
        if (token !== armGeneration) return;
        pendingArmToken = null;
        try {
          activeController.disable();
        } catch {
          // The refusal already leaves the open mic off.
        }
        stopMicrophoneTracks();
        notifyOpenMic(false);
        reportFailure(error);
        return;
      }
      if (token !== armGeneration) {
        if (!openMicEnabled && activeController.enabled !== false) {
          try {
            activeController.disable();
          } catch {
            // A superseded activation stays disarmed.
          }
        }
        return;
      }
      pendingArmToken = null;
      notifyOpenMic(true);
    },
    handlePreferenceRevocation(
      preference: Readonly<{ micConsent?: string | null; consent?: string | null }> | null | undefined,
    ): boolean {
      if (preference === null || preference === undefined) return false;
      if (!isRevocationPreference(preference)) return false;
      revokeActiveRuntime(true, preference.micConsent ?? "undecided");
      return true;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      armGeneration += 1;
      pendingArmToken = null;
      unregisterDisarm?.();
      unregisterDisarm = undefined;
      const activeController = controller;
      if (activeController !== undefined) {
        try {
          activeController.disable();
        } catch {
          // Unmount cleanup still stops every registered capture resource below.
        }
      }
      stopMicrophoneTracks();
      if (playbackClient !== undefined) {
        try {
          playbackClient.stopAll();
        } catch {
          // Disposal has no panel left to surface a playback close failure to.
        }
      }
      notifyOpenMic(false);
    },
  });
}

export type UseVoiceRuntimeOptions = Readonly<{
  voiceView: VoiceView;
  labels: VoiceRuntimeLabels;
  csrfToken: string;
  report?: VoiceRuntimeNoticeReporter;
  createOpenMicController?: VoiceRuntimeOpenMicControllerFactory;
  createPlaybackClient?: VoiceRuntimePlaybackClientFactory;
  openMicControllerOptions?: Partial<OpenMicControllerOptions>;
}>;

export type UseVoiceRuntimeResult = Readonly<{
  openMicEnabled: boolean;
  onOpenMicToggle: (next: boolean) => Promise<void>;
  handlePreferenceRevocation: (
    preference: Readonly<{ micConsent?: string | null; consent?: string | null }> | null | undefined,
  ) => boolean;
}>;

export function useVoiceRuntime(options: UseVoiceRuntimeOptions): UseVoiceRuntimeResult {
  const [openMicEnabled, setOpenMicEnabled] = useState(false);
  const reportRef = useRef(options.report);
  reportRef.current = options.report;
  const labelsRef = useRef(options.labels);
  labelsRef.current = options.labels;
  const bindingRef = useRef<VoiceRuntimeBinding | null>(null);
  if (bindingRef.current === null) {
    bindingRef.current = createVoiceRuntimeBinding({
      labels: labelsRef.current,
      csrfToken: options.csrfToken,
      reportNotice: (notice) => reportRef.current?.(notice),
      createOpenMicController: options.createOpenMicController,
      createPlaybackClient: options.createPlaybackClient,
      openMicControllerOptions: options.openMicControllerOptions,
      onOpenMicEnabledChange: setOpenMicEnabled,
    });
  }
  const binding = bindingRef.current;
  useEffect(() => {
    binding.setLabels(options.labels);
    binding.setCsrfToken(options.csrfToken);
  }, [binding, options.labels, options.csrfToken]);
  useEffect(() => {
    binding.setVoiceView(options.voiceView);
  }, [binding, options.voiceView]);
  useEffect(() => {
    return () => {
      binding.dispose();
    };
  }, [binding]);
  const onOpenMicToggle = useCallback((next: boolean) => binding.onOpenMicToggle(next), [binding]);
  const handlePreferenceRevocation = useCallback(
    (preference: Readonly<{ micConsent?: string | null; consent?: string | null }> | null | undefined) =>
      binding.handlePreferenceRevocation(preference),
    [binding],
  );
  return Object.freeze({ openMicEnabled, onOpenMicToggle, handlePreferenceRevocation });
}
