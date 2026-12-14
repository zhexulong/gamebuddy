import { ChevronRight } from "lucide-react";
import { type ReactElement, useCallback, useState } from "react";
import { problemTextWithCode } from "../composed-problem-view";
import type { Locale, Messages } from "../i18n";
import {
  type CompanionProfileV1,
  MAX_GAME_PROMPT_ADDITION_CHARS,
  type ManagementPipelineApi,
  type TavernGamePromptAdditionV1,
  TavernProblemError,
} from "../management-pipeline-api";
import { CompanionHabitsSection } from "./CompanionHabitsSection";
import { characterLabels } from "./character-domain-labels";
import { useDraft } from "./surface-drafts";

type AdditionLoadState =
  | Readonly<{ kind: "idle" }>
  | Readonly<{ kind: "loading" }>
  | Readonly<{ kind: "unavailable" }>
  | Readonly<{ kind: "error" }>
  | Readonly<{ kind: "ready"; record: TavernGamePromptAdditionV1; pending: boolean }>;

type HabitsLoadState =
  | Readonly<{ kind: "idle" }>
  | Readonly<{ kind: "loading" }>
  | Readonly<{ kind: "unavailable" }>
  | Readonly<{ kind: "ready"; profile: CompanionProfileV1 }>;

/**
 * Surfaces the player's own game-side customization (everyday prompt instructions and companion
 * habit switches) directly on the Game surface, sharing the single Host authority and browser draft
 * with Settings and the companion inspector.
 */
export function GameCompanionPreferences({
  api,
  csrfToken,
  labels,
  locale,
  companionHandle,
}: Readonly<{
  api: ManagementPipelineApi;
  csrfToken: string;
  labels: Messages;
  locale: Locale;
  companionHandle: string | null;
}>): ReactElement {
  const [additionView, setAdditionView] = useState<AdditionLoadState>({ kind: "idle" });
  const [habitsView, setHabitsView] = useState<HabitsLoadState>({ kind: "idle" });
  const [saveNotice, setSaveNotice] = useState<Readonly<{ kind: "saved" | "problem"; text: string }> | null>(null);
  const additionDraft = useDraft(
    "settings.game-prompt-addition",
    additionView.kind === "ready" ? additionView.record.addition : "",
  );

  const loadAddition = useCallback(async (): Promise<void> => {
    setAdditionView({ kind: "loading" });
    try {
      const record = await api.readGamePromptAddition();
      setAdditionView({ kind: "ready", record, pending: false });
    } catch (error) {
      if (error instanceof TavernProblemError && error.status === 404) {
        setAdditionView({ kind: "unavailable" });
      } else {
        setAdditionView({ kind: "error" });
      }
    }
  }, [api]);

  const loadHabits = useCallback(async (): Promise<void> => {
    if (companionHandle === null) return;
    setHabitsView({ kind: "loading" });
    try {
      const profile = await api.readCompanionProfile(companionHandle);
      setHabitsView({ kind: "ready", profile });
    } catch {
      setHabitsView({ kind: "unavailable" });
    }
  }, [api, companionHandle]);

  const loadOnOpen = (): void => {
    if (additionView.kind === "idle") void loadAddition();
    if (companionHandle !== null && habitsView.kind === "idle") void loadHabits();
  };

  const saveAddition = (): void => {
    if (additionView.kind !== "ready" || additionView.pending) return;
    const current = additionView;
    const sent = additionDraft.value;
    setSaveNotice(null);
    setAdditionView({ ...current, pending: true });
    void (async () => {
      try {
        const written = await api.updateGamePromptAddition(
          { expectedRevision: current.record.revision, addition: sent },
          csrfToken,
        );
        setAdditionView({ kind: "ready", record: written, pending: false });
        additionDraft.release(sent);
        setSaveNotice({ kind: "saved", text: labels.gameSettingsSaved });
      } catch (error) {
        try {
          const refreshed = await api.readGamePromptAddition();
          setAdditionView({ kind: "ready", record: refreshed, pending: false });
        } catch {
          setAdditionView({ ...current, pending: false });
        }
        setSaveNotice({ kind: "problem", text: problemTextWithCode(labels.failure, error, labels) });
      }
    })();
  };

  return (
    <details
      className="game-diagnostics custom-disclosure"
      data-testid="game-companion-preferences"
      onToggle={(event) => {
        if (event.currentTarget.open) loadOnOpen();
      }}
    >
      <summary className="game-diagnostics-summary">
        <ChevronRight className="game-diagnostics-chevron" size={16} aria-hidden="true" />
        {labels.gameCompanionPreferences}
      </summary>
      <div data-game-preferences-addition>
        <p className="game-diagnostics-note">{labels.gamePromptAdditionHint}</p>
        {additionView.kind === "loading" && <p className="game-diagnostics-note">{labels.loading}</p>}
        {additionView.kind === "unavailable" && (
          <p className="game-diagnostics-note">{labels.gamePromptAdditionUnavailable}</p>
        )}
        {additionView.kind === "error" && (
          <div className="composer-actions">
            <p className="game-diagnostics-note">{labels.failure}</p>
            <button type="button" className="small-button" onClick={() => void loadAddition()}>
              {labels.problemRetryRead}
            </button>
          </div>
        )}
        {additionView.kind === "ready" && (
          <>
            <label className="management-settings-label" htmlFor="game-surface-prompt-addition">
              {labels.gamePromptAdditionField}
            </label>
            <textarea
              id="game-surface-prompt-addition"
              className="form-textarea"
              rows={4}
              maxLength={MAX_GAME_PROMPT_ADDITION_CHARS}
              disabled={additionView.pending}
              value={additionDraft.value}
              onChange={(event) => additionDraft.type(event.target.value.slice(0, MAX_GAME_PROMPT_ADDITION_CHARS))}
            />
            <p className="management-settings-hint" data-game-preferences-count>
              {labels.gamePromptAdditionCount
                .replace("{{count}}", String(additionDraft.value.length))
                .replace("{{max}}", String(MAX_GAME_PROMPT_ADDITION_CHARS))}
            </p>
            <p className="management-settings-hint" data-game-preferences-effective>
              {labels.gamePromptAdditionEffective}
            </p>
            <div className="composer-actions">
              <button
                type="button"
                className="small-button"
                disabled={additionView.pending}
                onClick={saveAddition}
                data-game-preferences-save
              >
                {labels.gamePromptAdditionSave}
              </button>
              {saveNotice !== null && (
                <span className="surface-model-notice" role="status" data-game-preferences-notice={saveNotice.kind}>
                  {saveNotice.text}
                </span>
              )}
            </div>
          </>
        )}
      </div>
      {companionHandle !== null && habitsView.kind === "ready" && (
        <CompanionHabitsSection
          habits={habitsView.profile.habits}
          profileRevision={habitsView.profile.revision}
          handle={companionHandle}
          api={api}
          csrfToken={csrfToken}
          labels={characterLabels(locale)}
          locale={locale}
        />
      )}
    </details>
  );
}
