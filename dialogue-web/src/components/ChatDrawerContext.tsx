import { useEffect, useState, type ReactElement } from "react";
import type { Messages } from "../i18n";
import type { ManagementPipelineApi, TavernConnectionActiveV1 } from "../management-pipeline-api";
import { type PresetAssemblyReadV1, readPresetAssemblySurface } from "../preset-assembly-surface";

/**
 * Compact context summary and cross-surface shortcuts rendered inside Chat's settings drawer.
 * Reads connection/preset status gracefully on open so callers that do not mock those endpoints
 * still keep the drawer functional.
 */
export function ChatDrawerContext({
  companionName,
  worldInfo,
  api,
  labels,
  managementAvailable,
  onOpenSettings,
  onOpenPresets,
  onOpenCharacters,
}: Readonly<{
  companionName: string;
  worldInfo: Readonly<{ items: readonly { selected: boolean; pending: boolean }[] }> | null;
  api: ManagementPipelineApi;
  labels: Messages;
  managementAvailable: boolean;
  onOpenSettings: () => void;
  onOpenPresets: () => void;
  onOpenCharacters: () => void;
}>): ReactElement {
  const [activeConnection, setActiveConnection] = useState<TavernConnectionActiveV1 | null>(null);
  const [presetRead, setPresetRead] = useState<PresetAssemblyReadV1 | null>(null);

  useEffect(() => {
    let cancelled = false;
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
    return () => {
      cancelled = true;
    };
  }, [api]);

  const attachedCount =
    worldInfo === null ? null : worldInfo.items.filter((item) => item.selected || item.pending).length;

  const presetText = (() => {
    const active = presetRead?.activePreset;
    if (active === undefined) return null;
    if (active.state === "none") return labels.chatContextPresetNone;
    const entry = presetRead?.presets.find((item) => item.presetId === active.presetId);
    return entry?.name ?? active.presetId;
  })();

  return (
    <section className="chat-drawer-context" aria-label={labels.chatContextSummary} data-chat-drawer-context>
      <h3 className="surface-model-settings-title">{labels.chatContextSummary}</h3>
      <dl className="chat-drawer-context-facts">
        <div className="chat-drawer-context-row">
          <dt>{labels.chatContextCompanion}</dt>
          <dd>{companionName}</dd>
        </div>
        {activeConnection !== null && (
          <div className="chat-drawer-context-row">
            <dt>{labels.chatContextConnection}</dt>
            <dd>{`${activeConnection.providerLabel} · ${activeConnection.modelLabel}`}</dd>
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
          </>
        )}
      </div>
    </section>
  );
}
