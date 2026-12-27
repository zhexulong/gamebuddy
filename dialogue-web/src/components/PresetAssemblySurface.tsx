/**
 * The Preset peer surface: what the assembly actually does with the preset the player imported.
 *
 * Design (`design/architecture/tavern-preset-compatibility.md` §2.1, §2.5, §4) is that a preset is read-only -
 * imported once, edited by nobody - so this surface has no editor, no switch and no command. It answers the four
 * questions a player can otherwise only guess at, and it answers each one by NAME:
 *
 *  - how many entries there are, and which of them are switched off (a switched-off entry is listed, not hidden:
 *    the world book's own lesson - a switch the player cannot see is a switch that looks broken);
 *  - which markers have no content source (`unfilled`), because a blank region is not a fact and an omitted entry
 *    is a fact nobody can see at all;
 *  - which macros this product will not evaluate, each with the code that says so
 *    (`macro_not_implemented:<name>` / `macro_unknown:<name>`);
 *  - that depth injection exists at all: how many blocks, and at which depths;
 *  - what each sampler key will actually be sent as, and which layer decided it (`preset` / `model` /
 *    `thinking-level` / `unset`). This is the one fact the preset's own file cannot answer (§5): the model or the
 *    thinking level may override a value the preset wrote, so a panel that echoed the written value would be telling
 *    the player about a request nobody sends. Every key gets a row, `unset` ones included - an omitted row reads as
 *    "there is no such setting" rather than "nothing is sent";
 *  - which fields the preset states that this product recognises and does NOT send, each with the class of reason. The
 *    sampler rows above are not everything a preset can say: a `seed`, an `n` or a context budget is silently inert,
 *    and a readout that stays silent about them makes this panel an incomplete answer to "did my file take effect".
 *
 * The read is one GET on mount. A read that fails says which of the two things went wrong, and never renders an empty
 * assembly: "no preset was imported", "the Host would not serve the read" and "the Host served something this build
 * cannot read" are three different facts and a player acts differently on each.
 */
import { ArrowLeft, ChevronRight, ScrollText } from "lucide-react";
import { type ChangeEvent, type ReactElement, type RefObject, useEffect, useRef, useState } from "react";
import { assertNever } from "../assert-never";
import type { Messages } from "../i18n";
import {
  type PresetActiveBindingV1,
  type PresetAssemblyBranchesV1,
  type PresetAssemblySurfaceV1,
  type PresetAssemblyReadV1,
  type PresetBranchEntryV1,
  type PresetNotAppliedV1,
  PresetAssemblyProtocolError,
  PresetAssemblyRefusedError,
  bindPreset,
  deletePreset,
  exportPreset,
  importPreset,
  readPresetAssemblySurface,
  setPresetEntryEnabled,
} from "../preset-assembly-surface";
import { SurfaceView } from "./SurfaceView";
import { useArmedConfirmation } from "./armed-confirmation";

type PresetNotice = Readonly<{ kind: "success" | "failure"; text: string }>;

type PresetAssemblyView =
  | Readonly<{ kind: "loading" }>
  /** The Host did not serve the read: a status that is not `200`, or a transport that never reached it. */
  | Readonly<{ kind: "failed" }>
  /** It did answer, and the body is not the readout this build can show: a reply the mirror refuses. */
  | Readonly<{ kind: "unreadable" }>
  | Readonly<{ kind: "ready"; read: PresetAssemblyReadV1 }>;

/**
 * Which preset is in force, as this panel can know it: the contract's three states, plus `unreported` for a body that
 * does not carry the fact (the contract marks it `Type.Optional`).
 */
type PresetBindingShown = PresetActiveBindingV1 | Readonly<{ state: "unreported" }>;

/**
 * Which of the two failure states a read that produced no readout is.
 *
 * `PresetAssemblyProtocolError` is the mirror's one "the reply is not the published readout" fact: a 200 whose body
 * does not validate, a body that is not JSON at all. Everything else - a status the Host refused, a transport that
 * never reached it - is a read that was not served. The two ask for opposite things, so the panel may not call the
 * second fact by the first one's name: a refused read is answered by reading again, and a reply this build cannot
 * read is answered by a build that knows what the Host now says, where retrying changes nothing.
 */
function presetAssemblyReadFailure(error: unknown): "failed" | "unreadable" {
  return error instanceof PresetAssemblyProtocolError ? "unreadable" : "failed";
}

export function PresetAssemblySurface({
  labels,
  csrfToken,
  onBack,
  restoreFocusTo,
}: Readonly<{
  labels: Messages;
  csrfToken?: string;
  /**
   * Where the readout returns to: the Settings surface that opened it. The shell owns the route, so
   * this surface is handed the move rather than deciding where the player goes next.
   */
  onBack: () => void;
  /** The disclosure's own button, which is the control this surface was opened from. */
  restoreFocusTo: RefObject<HTMLElement | null>;
}>): ReactElement {
  return (
    <SurfaceView
      title={labels.presetsPanel}
      testId="presets-surface"
      icon={ScrollText}
      className="surface-panel"
      restoreFocusTo={restoreFocusTo}
    >
      {/* The readout's way out. It is a full-region page reached from a disclosure inside Settings,
          so leaving it is a step BACK to the surface that opened it - not a jump to the
          conversation, which would skip the page the player was working in. It sits above the
          panel's own prose and is the first thing in the tab order, so a keyboard player lands on
          it before the read-only facts. */}
      <div className="preset-back-bar">
        <button type="button" className="small-button" data-testid="presets-back" onClick={onBack}>
          <ArrowLeft size={16} aria-hidden="true" />
          {labels.presetBackToSettings}
        </button>
      </div>
      <PresetAssemblyPanel labels={labels} csrfToken={csrfToken} />
    </SurfaceView>
  );
}

function cleanPresetIdFromFilename(filename: string): string {
  const base = filename.replace(/\.json$/iu, "");
  const sanitized = base
    .replace(/[^A-Za-z0-9._-]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 128);
  return sanitized.length > 0 ? sanitized : "preset";
}

function PresetAssemblyPanel({ labels, csrfToken }: Readonly<{ labels: Messages; csrfToken?: string }>): ReactElement {
  const [view, setView] = useState<PresetAssemblyView>({ kind: "loading" });
  const [notice, setNotice] = useState<PresetNotice | null>(null);
  const [importing, setImporting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState<string | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const importInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const read = await readPresetAssemblySurface();
        if (live) setView({ kind: "ready", read });
      } catch (error) {
        if (live) setView({ kind: presetAssemblyReadFailure(error) });
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  const handleImportFile = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file === undefined || csrfToken === undefined || importing) return;
    setImporting(true);
    setNotice(null);
    try {
      let parsed: unknown;
      try {
        parsed = JSON.parse(await file.text());
      } catch {
        setNotice({ kind: "failure", text: labels.presetImportInvalid });
        return;
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        setNotice({ kind: "failure", text: labels.presetImportInvalid });
        return;
      }
      const presetId = cleanPresetIdFromFilename(file.name);
      const read = await importPreset({ presetId, document: parsed as Record<string, unknown> }, csrfToken);
      setView({ kind: "ready", read });
      setNotice({
        kind: "success",
        text: labels.presetImportedNotice.replace("{{name}}", presetId),
      });
    } catch (error) {
      if (error instanceof PresetAssemblyRefusedError) {
        if (error.status === 409) setNotice({ kind: "failure", text: labels.presetImportDuplicate });
        else if (error.status === 400 || error.status === 422)
          setNotice({ kind: "failure", text: labels.presetImportInvalid });
        else setNotice({ kind: "failure", text: labels.presetActionFailed });
      } else {
        setNotice({ kind: "failure", text: labels.presetActionFailed });
      }
    } finally {
      setImporting(false);
    }
  };

  const handleBind = async (presetId: string | null): Promise<void> => {
    if (csrfToken === undefined || saving) return;
    setSaving(true);
    setNotice(null);
    try {
      const read = await bindPreset(presetId, csrfToken);
      setView({ kind: "ready", read });
      setNotice({ kind: "success", text: labels.presetBoundNotice });
    } catch {
      setNotice({ kind: "failure", text: labels.presetActionFailed });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (presetId: string): Promise<void> => {
    if (csrfToken === undefined || saving) return;
    setSaving(true);
    setNotice(null);
    try {
      const read = await deletePreset(presetId, csrfToken);
      setDeleteConfirmId(null);
      setView({ kind: "ready", read });
      setNotice({ kind: "success", text: labels.presetDeletedNotice });
    } catch {
      setDeleteConfirmId(null);
      setNotice({ kind: "failure", text: labels.presetActionFailed });
    } finally {
      setSaving(false);
    }
  };

  const handleSetEntryEnabled = async (presetId: string, identifier: string, enabled: boolean): Promise<void> => {
    if (csrfToken === undefined || saving) return;
    setSaving(true);
    setNotice(null);
    try {
      const read = await setPresetEntryEnabled({ presetId, identifier, enabled }, csrfToken);
      setView({ kind: "ready", read });
      setNotice({
        kind: "success",
        text: enabled ? labels.presetEntryEnabledNotice : labels.presetEntryDisabledNotice,
      });
    } catch {
      setNotice({ kind: "failure", text: labels.presetActionFailed });
    } finally {
      setSaving(false);
    }
  };

  const handleExport = async (presetId: string): Promise<void> => {
    if (exporting !== null) return;
    setExporting(presetId);
    setNotice(null);
    try {
      const exported = await exportPreset(presetId);
      const fileName = `${exported.presetId}.json`;
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(exported.document, null, 2)], { type: "application/json" }),
      );
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = fileName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 0);
      setNotice({ kind: "success", text: labels.presetExportedNotice.replace("{{file}}", fileName) });
    } catch {
      setNotice({ kind: "failure", text: labels.presetActionFailed });
    } finally {
      setExporting(null);
    }
  };

  const activePresetId =
    view.kind === "ready" && view.read.activePreset?.state === "bound" ? view.read.activePreset.presetId : null;

  return (
    <div data-preset-readout>
      <p className="management-settings-hint">{labels.presetReadOnlyHint}</p>
      {csrfToken !== undefined && (
        <div className="preset-toolbar">
          <button
            type="button"
            className="small-button"
            data-preset-import-trigger
            disabled={importing}
            onClick={() => importInputRef.current?.click()}
          >
            {labels.presetImportButton}
          </button>
          <input
            ref={importInputRef}
            type="file"
            accept=".json,application/json"
            aria-label={labels.presetImportFileLabel}
            className="card-import-file-input"
            tabIndex={-1}
            disabled={importing}
            data-preset-import-file
            onChange={(event) => void handleImportFile(event)}
          />
        </div>
      )}
      {notice !== null && (
        <p role="status" className={notice.kind === "success" ? "success-banner" : "error-banner"} data-preset-notice>
          {notice.text}
        </p>
      )}
      {view.kind === "loading" && <p>{labels.loading}</p>}
      {view.kind === "failed" && (
        <p role="status" className="error-banner" data-preset-read-failed>
          {labels.presetReadFailed}
        </p>
      )}
      {view.kind === "unreadable" && (
        <p role="status" className="error-banner" data-preset-reply-unreadable>
          {labels.presetReplyUnreadable}
        </p>
      )}
      {view.kind === "ready" && <ActivePresetLine binding={view.read.activePreset} labels={labels} />}
      {view.kind === "ready" && view.read.presets.length === 0 && <p data-preset-none>{labels.presetEmpty}</p>}
      {view.kind === "ready" &&
        view.read.presets.map((preset) => (
          <PresetAssemblyRow
            key={preset.presetId}
            preset={preset}
            labels={labels}
            canManage={csrfToken !== undefined}
            isBound={activePresetId === preset.presetId}
            saving={saving}
            exporting={exporting}
            deleteArmed={deleteConfirmId === preset.presetId}
            onBind={(presetId) => void handleBind(presetId)}
            onExport={(presetId) => void handleExport(presetId)}
            onArmDelete={(presetId) => setDeleteConfirmId(presetId)}
            onCancelDelete={() => setDeleteConfirmId(null)}
            onConfirmDelete={(presetId) => void handleDelete(presetId)}
            onToggleEntry={(presetId, identifier, nextEnabled) =>
              void handleSetEntryEnabled(presetId, identifier, nextEnabled)
            }
          />
        ))}
    </div>
  );
}

/**
 * Which preset is in force, always drawn - the contract's three states plus the one only this panel can see.
 *
 * `unreported` is that fourth one, and it is not a state the contract has: `activePreset` is `Type.Optional` on the
 * Host's body, so a Host that predates the fact still reads. Rendering nothing for the absent fact made "no preset is
 * bound" (the contract's own `none`) and "this build was never told" indistinguishable, and both looked exactly like
 * a panel that never loaded. One line, one attribute, one vocabulary: the state is the attribute's value, taken from
 * the contract's union where the contract has the state and named `unreported` where it does not.
 */
function ActivePresetLine({
  binding,
  labels,
}: Readonly<{ binding: PresetActiveBindingV1 | undefined; labels: Messages }>): ReactElement {
  const shown: PresetBindingShown = binding ?? { state: "unreported" };
  return (
    <p
      className="management-settings-hint"
      data-preset-active={shown.state}
      data-preset-active-preset={"presetId" in shown ? shown.presetId : undefined}
    >
      {activePresetLine(shown, labels)}
    </p>
  );
}

/**
 * Which preset is in force, in the surface's own words.
 *
 * Every state is rendered, because each asks the player something different: `none` is a choice nobody made yet,
 * `bound` says which preset assembles the requests, `missing` is a binding whose preset is gone - the one case where
 * doing nothing leaves the player with an assembly they did not choose - and `unreported` is a Host that sent no
 * binding fact at all, which is a fact about the panel and never a claim that nothing is bound. The switch is
 * exhaustive over the union, so a state added later is a compile error rather than another silent "none".
 */
function activePresetLine(binding: PresetBindingShown, labels: Messages): string {
  switch (binding.state) {
    case "bound":
      return labels.presetActiveBound.replace("{{preset}}", binding.presetId);
    case "missing":
      return labels.presetActiveMissing.replace("{{preset}}", binding.presetId);
    case "unreported":
      return labels.presetActiveUnreported;
    case "none":
      return labels.presetActiveNone;
    default:
      return assertNever(binding);
  }
}

/** One imported preset, as the four facts plus the counts that frame them. */
function PresetAssemblyRow({
  preset,
  labels,
  canManage,
  isBound,
  saving,
  exporting,
  deleteArmed,
  onBind,
  onExport,
  onArmDelete,
  onCancelDelete,
  onConfirmDelete,
  onToggleEntry,
}: Readonly<{
  preset: PresetAssemblySurfaceV1;
  labels: Messages;
  canManage: boolean;
  isBound: boolean;
  saving: boolean;
  exporting: string | null;
  deleteArmed: boolean;
  onBind: (presetId: string | null) => void;
  onExport: (presetId: string) => void;
  onArmDelete: (presetId: string) => void;
  onCancelDelete: () => void;
  onConfirmDelete: (presetId: string) => void;
  onToggleEntry: (presetId: string, identifier: string, nextEnabled: boolean) => void;
}>): ReactElement {
  const deletePair = useArmedConfirmation(deleteArmed, onCancelDelete);
  const displayName = preset.name ?? preset.presetId;

  return (
    <section className="management-settings-section" aria-label={displayName} data-preset-assembly={preset.presetId}>
      <h3>{displayName}</h3>
      {canManage &&
        (deleteArmed ? (
          <div
            className="preset-delete-confirm"
            role="group"
            data-preset-delete-confirm={preset.presetId}
            onKeyDown={deletePair.onConfirmKeyDown}
          >
            <p className="management-settings-hint" role="status">
              {labels.presetDeleteConfirmPrompt.replace("{{name}}", displayName)}
            </p>
            <div className="preset-delete-confirm-actions">
              <button
                type="button"
                className="small-button danger"
                data-preset-delete-confirm-yes
                disabled={saving}
                onClick={() => onConfirmDelete(preset.presetId)}
              >
                {labels.presetDeleteConfirmYes}
              </button>
              <button
                ref={deletePair.cancelRef}
                type="button"
                className="small-button"
                data-preset-delete-confirm-no
                onClick={deletePair.cancel}
              >
                {labels.presetDeleteConfirmNo}
              </button>
            </div>
          </div>
        ) : (
          <div className="preset-card-actions">
            <button
              type="button"
              className={isBound ? "small-button" : "small-button primary"}
              data-preset-bind={isBound ? undefined : preset.presetId}
              data-preset-unbind={isBound ? preset.presetId : undefined}
              disabled={saving}
              onClick={() => onBind(isBound ? null : preset.presetId)}
            >
              {isBound ? labels.presetUnbind : labels.presetBind}
            </button>
            <button
              type="button"
              className="small-button"
              data-preset-export={preset.presetId}
              disabled={exporting !== null}
              onClick={() => onExport(preset.presetId)}
            >
              {labels.presetExport}
            </button>
            <button
              ref={deletePair.triggerRef}
              type="button"
              className="small-button danger"
              data-preset-delete={preset.presetId}
              disabled={saving}
              onClick={() => onArmDelete(preset.presetId)}
            >
              {labels.presetDelete}
            </button>
          </div>
        ))}
      <p className="management-settings-hint" data-preset-entries>
        {labels.presetEntriesLine
          .replace("{{total}}", String(preset.entries.total))
          .replace("{{enabled}}", String(preset.entries.enabled))
          .replace("{{disabled}}", String(preset.entries.disabled))}
      </p>

      {preset.disabledEntries.length > 0 && (
        <>
          <h4>{labels.presetDisabledTitle}</h4>
          <ul data-preset-disabled>
            {preset.disabledEntries.map((identifier) => (
              <li key={identifier} data-preset-disabled-entry={identifier} className="preset-disabled-row">
                <span>{identifier}</span>
                {canManage && (
                  <button
                    type="button"
                    className="small-button"
                    data-preset-entry-enable={identifier}
                    disabled={saving}
                    onClick={() => onToggleEntry(preset.presetId, identifier, true)}
                  >
                    {labels.presetEntryEnable}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}

      {preset.unfilledMarkers.length > 0 && (
        <>
          <h4>{labels.presetUnfilledTitle}</h4>
          <ul data-preset-unfilled>
            {preset.unfilledMarkers.map((marker) => (
              <li key={marker} data-preset-marker={marker}>
                {marker}
              </li>
            ))}
          </ul>
        </>
      )}

      {preset.macros.length > 0 && (
        <>
          <h4>{labels.presetMacrosTitle}</h4>
          <ul data-preset-macros>
            {preset.macros.map((macro) => (
              <li key={macro.code} data-preset-macro={macro.code}>
                <code>{macro.code}</code> <span>({macro.entries.join(", ")})</span>
              </li>
            ))}
          </ul>
        </>
      )}

      {preset.depth.count > 0 && (
        <details className="custom-disclosure" data-preset-depth-disclosure>
          <summary>
            <ChevronRight size={16} aria-hidden="true" />
            {labels.presetDepthTitle} ({preset.depth.count})
          </summary>
          <p className="management-settings-hint" data-preset-depth-line>
            {labels.presetDepthLine
              .replace("{{count}}", String(preset.depth.count))
              .replace("{{depths}}", preset.depth.depths.join(", "))}
          </p>
          <ul data-preset-depth-blocks>
            {preset.depth.blocks.map((block) => (
              <li key={block.identifier} data-preset-depth-block={block.identifier} className="preset-disabled-row">
                <span>
                  {block.identifier} · {block.depth}
                </span>
                {canManage && (
                  <button
                    type="button"
                    className="small-button"
                    data-preset-entry-disable={block.identifier}
                    disabled={saving}
                    onClick={() => onToggleEntry(preset.presetId, block.identifier, false)}
                  >
                    {labels.presetEntryDisable}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}

      {preset.notApplied.length > 0 && (
        <>
          <h4>{labels.presetNotAppliedTitle}</h4>
          <ul data-preset-not-applied>
            {preset.notApplied.map((row) => (
              <li key={row.field} data-preset-not-applied-field={row.field} data-preset-not-applied-code={row.code}>
                <code>{row.field}</code> {notAppliedReason(row, labels)}
              </li>
            ))}
          </ul>
        </>
      )}

      <details className="custom-disclosure" data-preset-diagnostics-disclosure>
        <summary>
          <ChevronRight size={16} aria-hidden="true" />
          {labels.settingsTabAdvanced}
        </summary>
        <h4>{labels.presetSamplingTitle}</h4>
        <p className="management-settings-hint" data-preset-sampling-hint>
          {labels.presetSamplingHint}
        </p>
        {"unavailable" in preset.sampling ? (
          <p className="management-settings-hint" data-preset-sampling-unavailable={preset.sampling.unavailable}>
            {labels.presetSamplingUnavailable}
          </p>
        ) : (
          <ul data-preset-sampling>
            {preset.sampling.map((row) => (
              <li key={row.key} data-preset-sampling-row={row.key}>
                <code>{row.key}</code> = {row.value === null ? "\u2014" : String(row.value)} ({row.source})
              </li>
            ))}
          </ul>
        )}
        {preset.disabledEntries.length === 0 && (
          <>
            <h4>{labels.presetDisabledTitle}</h4>
            <p className="management-settings-hint" data-preset-disabled-none>
              {labels.presetDisabledNone}
            </p>
          </>
        )}
        {preset.unfilledMarkers.length === 0 && (
          <>
            <h4>{labels.presetUnfilledTitle}</h4>
            <p className="management-settings-hint" data-preset-unfilled-none>
              {labels.presetUnfilledNone}
            </p>
          </>
        )}
        {preset.macros.length === 0 && (
          <>
            <h4>{labels.presetMacrosTitle}</h4>
            <p className="management-settings-hint" data-preset-macros-none>
              {labels.presetMacrosNone}
            </p>
          </>
        )}
        {preset.depth.count === 0 && (
          <>
            <h4>{labels.presetDepthTitle}</h4>
            <p className="management-settings-hint" data-preset-depth-none>
              {labels.presetDepthNone}
            </p>
          </>
        )}
        {preset.notApplied.length === 0 && (
          <>
            <h4>{labels.presetNotAppliedTitle}</h4>
            <p className="management-settings-hint" data-preset-not-applied-none>
              {labels.presetNotAppliedNone}
            </p>
          </>
        )}
      </details>

      {preset.branches !== undefined && (
        <PresetTreeBranches
          presetId={preset.presetId}
          branches={preset.branches}
          labels={labels}
          canManage={canManage}
          saving={saving}
          onToggleEntry={onToggleEntry}
        />
      )}
    </section>
  );
}

/**
 * The sentence for one recognised-and-not-sent field, keyed by the reason class the Host published.
 *
 * The class and not the Host's own prose: this panel speaks the interface language, and a sentence authored for a
 * reader of the Host would arrive here untranslated. The union is closed on both sides, so a class this build has no
 * line for cannot reach here - the validator refuses that body first.
 */
function notAppliedReason(row: PresetNotAppliedV1, labels: Messages): string {
  switch (row.code) {
    case "model_owned_setting":
      return labels.presetNotAppliedReasonModelOwnedSetting;
    case "host_owned_transport":
      return labels.presetNotAppliedReasonHostOwnedTransport;
    case "no_value_to_send":
      return labels.presetNotAppliedReasonNoValueToSend;
    case "one_completion_per_call":
      return labels.presetNotAppliedReasonOneCompletionPerCall;
    default:
      return assertNever(row.code);
  }
}

function PresetTreeBranches({
  presetId,
  branches,
  labels,
  canManage,
  saving,
  onToggleEntry,
}: Readonly<{
  presetId: string;
  branches: PresetAssemblyBranchesV1;
  labels: Messages;
  canManage: boolean;
  saving: boolean;
  onToggleEntry: (presetId: string, identifier: string, enabled: boolean) => void;
}>): ReactElement {
  return (
    <div className="preset-tree" data-preset-tree={presetId}>
      <div className="preset-tree-master" data-preset-branch="shared">
        <h4>{labels.presetTreeMasterTitle}</h4>
        <PresetBranchEntryList
          presetId={presetId}
          items={branches.shared}
          labels={labels}
          canManage={canManage}
          saving={saving}
          onToggleEntry={onToggleEntry}
        />
      </div>
      <div className="preset-tree-children">
        <div className="preset-tree-branch" data-preset-branch="chat">
          <h4>{labels.presetTreeChatTitle}</h4>
          <PresetBranchEntryList
            presetId={presetId}
            items={branches.chat}
            labels={labels}
            canManage={canManage}
            saving={saving}
            onToggleEntry={onToggleEntry}
          />
        </div>
        <div className="preset-tree-branch" data-preset-branch="game">
          <h4>{labels.presetTreeGameTitle}</h4>
          <p
            className="management-settings-hint"
            data-preset-game-mode={branches.hasExplicitGameBranch ? "native" : "fallback"}
          >
            {branches.hasExplicitGameBranch ? labels.presetTreeGameActiveHint : labels.presetTreeGameFallbackHint}
          </p>
          <PresetBranchEntryList
            presetId={presetId}
            items={branches.game}
            labels={labels}
            canManage={canManage}
            saving={saving}
            onToggleEntry={onToggleEntry}
          />
        </div>
      </div>
    </div>
  );
}

function PresetBranchEntryList({
  presetId,
  items,
  labels,
  canManage,
  saving,
  onToggleEntry,
}: Readonly<{
  presetId: string;
  items: readonly PresetBranchEntryV1[];
  labels: Messages;
  canManage: boolean;
  saving: boolean;
  onToggleEntry: (presetId: string, identifier: string, enabled: boolean) => void;
}>): ReactElement {
  if (items.length === 0) {
    return <p className="management-settings-hint">{labels.presetTreeBranchEmpty}</p>;
  }
  return (
    <ul className="preset-branch-entries">
      {items.map((item) => {
        const displayTitle = item.name ?? item.identifier;
        return (
          <li key={item.identifier} data-preset-branch-entry={item.identifier} className="preset-disabled-row">
            <span>
              {displayTitle}
              {item.depth !== null ? ` · @${String(item.depth)}` : ""}
            </span>
            {canManage && item.segment !== "unplaced" && (
              <button
                type="button"
                className="small-button"
                data-preset-branch-toggle={item.identifier}
                aria-label={`${item.enabled ? labels.presetEntryDisable : labels.presetEntryEnable}: ${displayTitle}`}
                disabled={saving}
                onClick={() => onToggleEntry(presetId, item.identifier, !item.enabled)}
              >
                {item.enabled ? labels.presetEntryDisable : labels.presetEntryEnable}
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
