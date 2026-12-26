import { useEffect, useState, type ReactElement } from "react";
import type { Messages } from "../i18n";
import type { ManagementPipelineApi, TavernConnectionActiveV1 } from "../management-pipeline-api";
import { type PresetAssemblyReadV1, readPresetAssemblySurface } from "../preset-assembly-surface";
import { readLastTurnTiming } from "./turn-timings";

/**
 * Compact context summary and cross-surface shortcuts rendered inside Chat's settings drawer.
 * Reads connection/preset/profile/memory status gracefully on open so callers that do not mock
 * those endpoints still keep the drawer functional.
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
  const [activeConnection, setActiveConnection] = useState<TavernConnectionActiveV1 | null>(null);
  const [presetRead, setPresetRead] = useState<PresetAssemblyReadV1 | null>(null);
  const [personaExcerpt, setPersonaExcerpt] = useState<string | null>(null);
  const [memoryCount, setMemoryCount] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    setPersonaExcerpt(null);
    void api
      .readConnection()
      .then((state) => {
        if (!cancelled) setActiveConnection(state.active);
      })
      .catch(() => undefined);
    void readPresetAssemblySurface()
      .then((read) => {
        if (!cancelled) setPresetRead(read);
      })
      .catch(() => undefined);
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
          setPersonaExcerpt(excerpt);
        })
        .catch(() => undefined);
    }
    void api
      .readMemory()
      .then((read) => {
        if (!cancelled) setMemoryCount(read.memories.filter((item) => item.status !== "archived").length);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [api, companionHandle]);

  const attachedCount =
    worldInfo === null ? null : worldInfo.items.filter((item) => item.selected || item.pending).length;

  const presetText = (() => {
    const active = presetRead?.activePreset;
    if (active === undefined) return null;
    if (active.state === "none") return labels.chatContextPresetNone;
    const entry = presetRead?.presets.find((item) => item.presetId === active.presetId);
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
        {personaExcerpt !== null && (
          <div className="chat-drawer-context-row">
            <dt>{labels.chatContextPersona}</dt>
            <dd className="chat-drawer-context-excerpt">{personaExcerpt}</dd>
          </div>
        )}
        {activeConnection !== null && (
          <div className="chat-drawer-context-row">
            <dt>{labels.chatContextConnection}</dt>
            <dd>
              <span>{`${activeConnection.providerLabel} · ${activeConnection.modelLabel}`}</span>
              {activeConnection.baseUrl !== null && activeConnection.baseUrl.length > 0 && (
                <span className="chat-drawer-context-endpoint">{activeConnection.baseUrl}</span>
              )}
            </dd>
          </div>
        )}
        {presetText !== null && (
          <div className="chat-drawer-context-row">
            <dt>{labels.chatContextPreset}</dt>
            <dd>{presetText}</dd>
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
        {memoryCount !== null && (
          <div className="chat-drawer-context-row">
            <dt>{labels.chatContextMemory}</dt>
            <dd>
              {memoryCount > 0
                ? labels.chatContextMemoryCount.replace("{{count}}", String(memoryCount))
                : labels.chatContextMemoryEmpty}
            </dd>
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
