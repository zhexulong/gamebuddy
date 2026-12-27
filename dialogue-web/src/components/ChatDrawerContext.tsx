import { useEffect, useState, type ReactElement } from "react";
import type { Messages } from "../i18n";
import type { ManagementPipelineApi, TavernConnectionActiveV1 } from "../management-pipeline-api";
import { type PresetAssemblyReadV1, readPresetAssemblySurface } from "../preset-assembly-surface";
import { readLastTurnTiming } from "./turn-timings";

type SectionState<T> =
  | Readonly<{ kind: "loading" }>
  | Readonly<{ kind: "ready"; value: T }>
  | Readonly<{ kind: "unavailable" }>;

/**
 * Compact context summary and cross-surface shortcuts rendered inside Chat's settings drawer.
 * Tracks connection/preset/profile/memory reads explicitly so failed reads surface as
 * unavailable rather than disappearing silently.
 */
export function ChatDrawerContext({
  companionName,
  companionHandle = null,
  worldInfo,
  api,
  labels,
  managementAvailable,
  onOpenSettings,
  onOpenPresets,
  onOpenCharacters,
  onOpenMemory,
}: Readonly<{
  companionName: string;
  companionHandle?: string | null;
  worldInfo: Readonly<{ items: readonly { selected: boolean; pending: boolean }[] }> | null;
  api: ManagementPipelineApi;
  labels: Messages;
  managementAvailable: boolean;
  onOpenSettings: () => void;
  onOpenPresets: () => void;
  onOpenCharacters: () => void;
  onOpenMemory?: () => void;
}>): ReactElement {
  const [connectionState, setConnectionState] = useState<SectionState<TavernConnectionActiveV1 | null>>({
    kind: "loading",
  });
  const [presetState, setPresetState] = useState<SectionState<PresetAssemblyReadV1>>({ kind: "loading" });
  const [personaState, setPersonaState] = useState<SectionState<string | null> | Readonly<{ kind: "idle" }>>({
    kind: "idle",
  });
  const [memoryState, setMemoryState] = useState<SectionState<number>>({ kind: "loading" });

  useEffect(() => {
    let cancelled = false;
    setConnectionState({ kind: "loading" });
    setPresetState({ kind: "loading" });
    setMemoryState({ kind: "loading" });
    setPersonaState(
      typeof companionHandle === "string" && companionHandle.length > 0 ? { kind: "loading" } : { kind: "idle" },
    );
    void api
      .readConnection()
      .then((state) => {
        if (!cancelled) setConnectionState({ kind: "ready", value: state.active });
      })
      .catch(() => {
        if (!cancelled) setConnectionState({ kind: "unavailable" });
      });
    void readPresetAssemblySurface()
      .then((read) => {
        if (!cancelled) setPresetState({ kind: "ready", value: read });
      })
      .catch(() => {
        if (!cancelled) setPresetState({ kind: "unavailable" });
      });
    if (typeof companionHandle === "string" && companionHandle.length > 0) {
      void api
        .readCompanionProfile(companionHandle)
        .then((profile) => {
          if (cancelled) return;
          const excerpt = profile.persona.present
            ? profile.persona.core?.trim() ||
              profile.persona.interactionStyle?.trim() ||
              profile.persona.expressionStyle?.trim() ||
              null
            : null;
          setPersonaState({ kind: "ready", value: excerpt });
        })
        .catch(() => {
          if (!cancelled) setPersonaState({ kind: "unavailable" });
        });
    }
    void api
      .readMemory()
      .then((read) => {
        if (!cancelled)
          setMemoryState({ kind: "ready", value: read.memories.filter((item) => item.status !== "archived").length });
      })
      .catch(() => {
        if (!cancelled) setMemoryState({ kind: "unavailable" });
      });
    return () => {
      cancelled = true;
    };
  }, [api, companionHandle]);

  const attachedCount =
    worldInfo === null ? null : worldInfo.items.filter((item) => item.selected || item.pending).length;

  const presetText = (() => {
    if (presetState.kind !== "ready") return null;
    const active = presetState.value.activePreset;
    if (active === undefined) return null;
    if (active.state === "none") return labels.chatContextPresetNone;
    const entry = presetState.value.presets.find((item) => item.presetId === active.presetId);
    return entry?.name ?? active.presetId;
  })();

  const lastTiming = readLastTurnTiming();
  const latencyText = (() => {
    if (lastTiming === null || lastTiming.totalMs === null) return null;
    const total = (lastTiming.totalMs / 1000).toFixed(1);
    if (lastTiming.ttftMs !== null) {
      const ttft = (lastTiming.ttftMs / 1000).toFixed(1);
      return labels.chatContextLatencyWithTtft.replace("{{ttft}}", ttft).replace("{{total}}", total);
    }
    return labels.chatContextLatencyValue.replace("{{total}}", total);
  })();

  return (
    <section className="chat-drawer-context" aria-label={labels.chatContextSummary} data-chat-drawer-context>
      <h3 className="surface-model-settings-title">{labels.chatContextSummary}</h3>
      <dl className="chat-drawer-context-facts">
        <div className="chat-drawer-context-row">
          <dt>{labels.chatContextCompanion}</dt>
          <dd>{companionName}</dd>
        </div>
        {personaState.kind === "ready" && personaState.value !== null && (
          <div className="chat-drawer-context-row">
            <dt>{labels.chatContextPersona}</dt>
            <dd className="chat-drawer-context-excerpt">{personaState.value}</dd>
          </div>
        )}
        {personaState.kind === "unavailable" && (
          <div className="chat-drawer-context-row" data-context-unavailable="persona">
            <dt>{labels.chatContextPersona}</dt>
            <dd className="chat-drawer-context-unavailable">{labels.chatContextUnavailable}</dd>
          </div>
        )}
        {connectionState.kind === "ready" && connectionState.value !== null && (
          <div className="chat-drawer-context-row">
            <dt>{labels.chatContextConnection}</dt>
            <dd>
              <span>{`${connectionState.value.providerLabel} · ${connectionState.value.modelLabel}`}</span>
              {connectionState.value.baseUrl !== null && connectionState.value.baseUrl.length > 0 && (
                <span className="chat-drawer-context-endpoint">{connectionState.value.baseUrl}</span>
              )}
            </dd>
          </div>
        )}
        {connectionState.kind === "unavailable" && (
          <div className="chat-drawer-context-row" data-context-unavailable="connection">
            <dt>{labels.chatContextConnection}</dt>
            <dd className="chat-drawer-context-unavailable">{labels.chatContextUnavailable}</dd>
          </div>
        )}
        {presetText !== null && (
          <div className="chat-drawer-context-row">
            <dt>{labels.chatContextPreset}</dt>
            <dd>{presetText}</dd>
          </div>
        )}
        {presetState.kind === "unavailable" && (
          <div className="chat-drawer-context-row" data-context-unavailable="preset">
            <dt>{labels.chatContextPreset}</dt>
            <dd className="chat-drawer-context-unavailable">{labels.chatContextUnavailable}</dd>
          </div>
        )}
        {attachedCount !== null && (
          <div className="chat-drawer-context-row">
            <dt>{labels.chatContextWorldBooks}</dt>
            <dd>
              {attachedCount > 0
                ? labels.chatContextWorldBooksAttached.replace("{{count}}", String(attachedCount))
                : labels.chatContextWorldBooksNone}
            </dd>
          </div>
        )}
        {memoryState.kind === "ready" && (
          <div className="chat-drawer-context-row">
            <dt>{labels.chatContextMemory}</dt>
            <dd>
              {memoryState.value > 0
                ? labels.chatContextMemoryCount.replace("{{count}}", String(memoryState.value))
                : labels.chatContextMemoryEmpty}
            </dd>
          </div>
        )}
        {memoryState.kind === "unavailable" && (
          <div className="chat-drawer-context-row" data-context-unavailable="memory">
            <dt>{labels.chatContextMemory}</dt>
            <dd className="chat-drawer-context-unavailable">{labels.chatContextUnavailable}</dd>
          </div>
        )}
        {latencyText !== null && (
          <div className="chat-drawer-context-row">
            <dt>{labels.chatContextLastTurnLatency}</dt>
            <dd>{latencyText}</dd>
          </div>
        )}
      </dl>
      <div className="chat-drawer-shortcuts">
        <button type="button" className="small-button" onClick={onOpenSettings}>
          {labels.settingsPanel}
        </button>
        {managementAvailable && (
          <>
            <button type="button" className="small-button" onClick={onOpenPresets}>
              {labels.presetsOpen}
            </button>
            <button type="button" className="small-button" onClick={onOpenCharacters}>
              {labels.charactersPanel}
            </button>
            {onOpenMemory !== undefined && (
              <button type="button" className="small-button" onClick={onOpenMemory}>
                {labels.memoryPanel}
              </button>
            )}
          </>
        )}
      </div>
    </section>
  );
}
