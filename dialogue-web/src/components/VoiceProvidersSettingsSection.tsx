import { type ReactElement, useState } from "react";
import { getClientDiagnostics, recordClientDiagnostic } from "../client-diagnostics";
import type { messages } from "../i18n";
import { resolveVoiceFailureHint, voiceFailureHintFromEntries } from "../voice-failure-hints";
import { ClientDiagnosticsDisclosure } from "./ClientDiagnosticsDisclosure";
import type {
  TavernVoiceProviderProbeOutcomeV1,
  TavernVoiceProviderStateV1,
  TavernVoiceProviderSttModeV1,
  TavernVoiceProviderTtsModeV1,
  TavernVoiceProviderUpdateCommandV1,
} from "../management-pipeline-api";

export type VoiceProvidersView =
  | Readonly<{ kind: "unavailable" }>
  | Readonly<{ kind: "loading" }>
  | Readonly<{ kind: "error"; failureCode?: string; failureStatus?: number }>
  | Readonly<{ kind: "ready"; state: TavernVoiceProviderStateV1; pending: boolean }>;

function isLoopbackUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase();
    return host === "127.0.0.1" || host === "localhost" || host === "[::1]";
  } catch {
    return false;
  }
}

export function validateProviderBaseUrl(baseUrl: string, allowLoopbackHttp: boolean): string | null {
  const trimmed = baseUrl.trim();
  if (trimmed.length === 0) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return "invalid_endpoint";
  }
  if (url.protocol === "https:") return null;
  if (url.protocol === "http:") {
    if (!isLoopbackUrl(trimmed)) return "https_required";
    return allowLoopbackHttp ? null : "loopback_opt_in_required";
  }
  return "invalid_endpoint";
}

function assertNeverOutcome(value: never): never {
  throw new Error(`unexpected_voice_probe_outcome:${String(value)}`);
}

function outcomeLabel(outcome: TavernVoiceProviderProbeOutcomeV1, labels: ReturnType<typeof messages>): string {
  switch (outcome) {
    case "connected":
      return labels.voiceProviderTestConnected;
    case "unauthorized":
      return labels.voiceProviderTestUnauthorized;
    case "invalid_endpoint":
      return labels.voiceProviderTestInvalidEndpoint;
    case "unreachable":
    case "timeout":
      return labels.voiceProviderTestUnreachable;
    case "rate_limited":
      return labels.voiceProviderTestRateLimited;
    case "not_found":
    case "endpoint_error":
    case "invalid_response":
      return `${labels.failure} (${outcome})`;
    default:
      return assertNeverOutcome(outcome);
  }
}

export function VoiceProvidersSettingsSection({
  providersView,
  labels,
  onSaveProviders,
  onTestProvider,
}: Readonly<{
  providersView: VoiceProvidersView;
  labels: ReturnType<typeof messages>;
  onSaveProviders?: (command: TavernVoiceProviderUpdateCommandV1) => void;
  onTestProvider?: (target: "tts" | "stt") => Promise<TavernVoiceProviderProbeOutcomeV1 | null>;
}>): ReactElement {
  const [activeTab, setActiveTab] = useState<"tts" | "stt">("tts");
  const [ttsDraft, setTtsDraft] = useState<{
    mode?: TavernVoiceProviderTtsModeV1;
    baseUrl?: string;
    model?: string;
    voice?: string;
    locale?: string;
    allowLoopbackHttp?: boolean;
    apiKey?: string;
  }>({});
  const [sttDraft, setSttDraft] = useState<{
    mode?: TavernVoiceProviderSttModeV1;
    baseUrl?: string;
    model?: string;
    locale?: string;
    allowLoopbackHttp?: boolean;
    apiKey?: string;
  }>({});
  const [probeStatus, setProbeStatus] = useState<string | null>(null);
  const [probeFailure, setProbeFailure] = useState<string | null>(null);
  const [endpointError, setEndpointError] = useState<string | null>(null);
  const diagnosticHint = voiceFailureHintFromEntries(getClientDiagnostics(), labels);
  const errorHint =
    providersView.kind === "error"
      ? resolveVoiceFailureHint({ code: providersView.failureCode, status: providersView.failureStatus }, labels)
      : null;
  const probeHint =
    probeFailure === null
      ? null
      : resolveVoiceFailureHint({ code: probeFailure, status: probeFailure === "rate_limited" ? 429 : null }, labels);
  const voiceHint = probeHint ?? errorHint ?? diagnosticHint;

  if (providersView.kind === "unavailable") {
    return (
      <section className="management-settings-section voice-settings-group" data-voice-providers-group>
        <h3>{labels.voiceGroupProviders}</h3>
        <p className="management-settings-hint">{labels.voiceProvidersUnavailable}</p>
        <ClientDiagnosticsDisclosure labels={labels} />
      </section>
    );
  }
  if (providersView.kind === "loading") {
    return (
      <section className="management-settings-section voice-settings-group" data-voice-providers-group>
        <h3>{labels.voiceGroupProviders}</h3>
        <p>{labels.loading}</p>
        <ClientDiagnosticsDisclosure labels={labels} />
      </section>
    );
  }
  if (providersView.kind === "error") {
    return (
      <section className="management-settings-section voice-settings-group" data-voice-providers-group>
        <h3>{labels.voiceGroupProviders}</h3>
        <p>{labels.failure}</p>
        {voiceHint !== null && (
          <p
            className="management-settings-hint voice-inline-error"
            role="alert"
            data-testid="voice-provider-failure-hint"
          >
            {voiceHint}
          </p>
        )}
        <ClientDiagnosticsDisclosure labels={labels} />
      </section>
    );
  }

  const { state, pending } = providersView;
  const isTts = activeTab === "tts";
  const current = isTts ? { ...state.tts, ...ttsDraft } : { ...state.stt, ...sttDraft };
  const needsEndpoint = current.mode === "openai_compatible" || current.mode === "local";
  const showLoopback = current.baseUrl.trim().length === 0 || isLoopbackUrl(current.baseUrl);

  const handleSave = (): void => {
    setEndpointError(null);
    if (needsEndpoint) {
      const urlIssue = validateProviderBaseUrl(current.baseUrl, current.allowLoopbackHttp);
      if (urlIssue !== null) {
        setEndpointError(
          urlIssue === "https_required"
            ? labels.voiceProviderErrorHttpsRequired
            : urlIssue === "loopback_opt_in_required"
              ? labels.voiceProviderErrorLoopbackOptIn
              : labels.voiceProviderTestInvalidEndpoint,
        );
        return;
      }
    }
    if (isTts) {
      onSaveProviders?.({
        expectedRevision: state.revision,
        tts: {
          mode: current.mode as TavernVoiceProviderTtsModeV1,
          baseUrl: current.baseUrl.trim(),
          model: current.model.trim(),
          voice: ("voice" in current ? current.voice : "").trim(),
          locale: current.locale.trim() || "auto",
          allowLoopbackHttp: current.allowLoopbackHttp,
          ...(ttsDraft.apiKey !== undefined && ttsDraft.apiKey.length > 0 ? { apiKey: ttsDraft.apiKey } : {}),
        },
      });
      setTtsDraft((prev) => ({ ...prev, apiKey: undefined }));
    } else {
      onSaveProviders?.({
        expectedRevision: state.revision,
        stt: {
          mode: current.mode as TavernVoiceProviderSttModeV1,
          baseUrl: current.baseUrl.trim(),
          model: current.model.trim(),
          locale: current.locale.trim() || "auto",
          allowLoopbackHttp: current.allowLoopbackHttp,
          ...(sttDraft.apiKey !== undefined && sttDraft.apiKey.length > 0 ? { apiKey: sttDraft.apiKey } : {}),
        },
      });
      setSttDraft((prev) => ({ ...prev, apiKey: undefined }));
    }
  };

  const handleClearKey = (): void => {
    onSaveProviders?.({
      expectedRevision: state.revision,
      ...(isTts ? { tts: { clearApiKey: true } } : { stt: { clearApiKey: true } }),
    });
  };

  const handleTest = (): void => {
    if (onTestProvider === undefined) return;
    setProbeStatus(labels.loading);
    setProbeFailure(null);
    void onTestProvider(activeTab).then((outcome) => {
      if (outcome === null) {
        setProbeStatus(labels.failure);
        return;
      }
      if (outcome !== "connected") {
        recordClientDiagnostic({
          source: "voice_providers",
          code: `voice_provider_test_${outcome}`,
          causeCode: outcome,
          ...(outcome === "rate_limited" ? { status: 429 } : {}),
          summary: `voice provider ${activeTab} test ${outcome}`,
        });
      }
      setProbeFailure(outcome === "connected" ? null : outcome);
      setProbeStatus(outcomeLabel(outcome, labels));
    });
  };

  return (
    <section className="management-settings-section voice-settings-group" data-voice-providers-group>
      <h3>{labels.voiceGroupProviders}</h3>
      <p className="management-settings-hint" data-voice-key-not-consent-notice>
        {labels.voiceProviderKeyNotConsent}
      </p>
      <div className="composer-actions" role="tablist" aria-label={labels.voiceGroupProviders}>
        <button
          type="button"
          role="tab"
          aria-selected={isTts}
          className="small-button"
          onClick={() => {
            setActiveTab("tts");
            setEndpointError(null);
            setProbeStatus(null);
            setProbeFailure(null);
          }}
        >
          {labels.voiceProviderTabTts}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={!isTts}
          className="small-button"
          onClick={() => {
            setActiveTab("stt");
            setEndpointError(null);
            setProbeStatus(null);
            setProbeFailure(null);
          }}
        >
          {labels.voiceProviderTabStt}
        </button>
      </div>

      <div className="voice-device-selector">
        <label htmlFor={`voice-provider-mode-${activeTab}`}>{labels.voiceProviderMode}</label>
        <select
          id={`voice-provider-mode-${activeTab}`}
          className="form-select"
          disabled={pending}
          value={current.mode}
          onChange={(event) => {
            if (isTts) {
              setTtsDraft((prev) => ({ ...prev, mode: event.target.value as TavernVoiceProviderTtsModeV1 }));
            } else {
              setSttDraft((prev) => ({ ...prev, mode: event.target.value as TavernVoiceProviderSttModeV1 }));
            }
          }}
        >
          {isTts ? (
            <>
              <option value="builtin_mimo">{labels.voiceProviderModeBuiltinMimo}</option>
              <option value="openai_compatible">{labels.voiceProviderModeOpenAi}</option>
              <option value="local">{labels.voiceProviderModeLocal}</option>
            </>
          ) : (
            <>
              <option value="builtin_groq">{labels.voiceProviderModeBuiltinGroq}</option>
              <option value="local_sensevoice">{labels.voiceProviderModeSenseVoice}</option>
              <option value="openai_compatible">{labels.voiceProviderModeOpenAi}</option>
              <option value="local">{labels.voiceProviderModeLocal}</option>
            </>
          )}
        </select>
      </div>

      {needsEndpoint && (
        <>
          <div className="voice-device-selector">
            <label htmlFor={`voice-provider-url-${activeTab}`}>{labels.voiceProviderBaseUrl}</label>
            <input
              id={`voice-provider-url-${activeTab}`}
              type="url"
              className="form-select"
              disabled={pending}
              value={current.baseUrl}
              placeholder="https://api.example.com/v1"
              onChange={(event) => {
                const value = event.target.value;
                if (isTts) setTtsDraft((prev) => ({ ...prev, baseUrl: value }));
                else setSttDraft((prev) => ({ ...prev, baseUrl: value }));
              }}
            />
          </div>
          {showLoopback && (
            <label className="voice-toggle-row">
              <input
                type="checkbox"
                className="voice-checkbox"
                checked={current.allowLoopbackHttp}
                disabled={pending}
                onChange={(event) => {
                  const checked = event.target.checked;
                  if (isTts) setTtsDraft((prev) => ({ ...prev, allowLoopbackHttp: checked }));
                  else setSttDraft((prev) => ({ ...prev, allowLoopbackHttp: checked }));
                }}
              />
              <span>{labels.voiceProviderAllowLoopback}</span>
            </label>
          )}
        </>
      )}

      <div className="voice-device-selector">
        <label htmlFor={`voice-provider-model-${activeTab}`}>{labels.voiceProviderModel}</label>
        <input
          id={`voice-provider-model-${activeTab}`}
          type="text"
          className="form-select"
          disabled={pending}
          value={current.model}
          onChange={(event) => {
            const value = event.target.value;
            if (isTts) setTtsDraft((prev) => ({ ...prev, model: value }));
            else setSttDraft((prev) => ({ ...prev, model: value }));
          }}
        />
      </div>

      {isTts && (
        <div className="voice-device-selector">
          <label htmlFor="voice-provider-voice-tts">{labels.voiceProviderVoiceId}</label>
          <input
            id="voice-provider-voice-tts"
            type="text"
            className="form-select"
            disabled={pending}
            value={"voice" in current ? current.voice : ""}
            onChange={(event) => setTtsDraft((prev) => ({ ...prev, voice: event.target.value }))}
          />
        </div>
      )}

      <div className="voice-device-selector">
        <label htmlFor={`voice-provider-key-${activeTab}`}>{labels.voiceProviderApiKey}</label>
        <input
          id={`voice-provider-key-${activeTab}`}
          type="password"
          autoComplete="off"
          className="form-select"
          disabled={pending}
          value={(isTts ? ttsDraft.apiKey : sttDraft.apiKey) ?? ""}
          placeholder={current.hasApiKey ? (current.apiKeyMask ?? labels.voiceProviderKeySaved) : ""}
          onChange={(event) => {
            const value = event.target.value;
            if (isTts) setTtsDraft((prev) => ({ ...prev, apiKey: value }));
            else setSttDraft((prev) => ({ ...prev, apiKey: value }));
          }}
        />
        {current.hasApiKey && (
          <p className="management-settings-hint" data-voice-provider-key-saved>
            {labels.voiceProviderKeySaved} {current.apiKeyMask ?? ""}
          </p>
        )}
      </div>

      {endpointError !== null && (
        <p className="management-settings-hint voice-inline-error" role="alert">
          {endpointError}
        </p>
      )}
      {probeStatus !== null && (
        <p className="management-settings-hint" data-voice-provider-probe-status>
          {probeStatus}
        </p>
      )}
      {voiceHint !== null && (
        <p
          className="management-settings-hint voice-inline-error"
          role="alert"
          data-testid="voice-provider-failure-hint"
        >
          {voiceHint}
        </p>
      )}

      <div className="composer-actions">
        {onSaveProviders !== undefined && (
          <button type="button" className="small-button" disabled={pending} onClick={handleSave}>
            {labels.voiceProviderSave}
          </button>
        )}
        {onSaveProviders !== undefined && current.hasApiKey && (
          <button type="button" className="small-button" disabled={pending} onClick={handleClearKey}>
            {labels.voiceProviderClearKey}
          </button>
        )}
        {onTestProvider !== undefined && (
          <button type="button" className="small-button" disabled={pending} onClick={handleTest}>
            {labels.voiceProviderTest}
          </button>
        )}
      </div>
      <ClientDiagnosticsDisclosure labels={labels} />
    </section>
  );
}
