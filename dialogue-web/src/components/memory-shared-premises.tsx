import { type ReactElement, useId, useRef, useState } from "react";
import { type Locale, type Messages, messages } from "../i18n";
import type { MemorySharedPremiseV1 } from "../management-pipeline-api";
import { fieldError } from "./field-error";
import { useDraftOverAuthority } from "./surface-drafts";

export type MemoryMutationOutcome = Readonly<{ kind: "saved" }> | Readonly<{ kind: "refused"; text: string }>;

type SharedPremisesMutation =
  | Readonly<{ operation: "shared_premises_edit"; saveId: string; content: string }>
  | Readonly<{ operation: "shared_premises_pause"; saveId: string; paused: boolean }>
  | Readonly<{ operation: "shared_premises_lock"; saveId: string; locked: boolean }>;

/**
 * Per-save shared premises: visible in the Memory surface so the player can read, edit and lock
 * what the companion treats as shared ground for one save, and can pause automatic rewriting
 * without editing the text.
 */
export function SharedPremisesSection({
  entries,
  locale,
  mutationAvailable,
  onMutate,
}: Readonly<{
  entries: readonly MemorySharedPremiseV1[];
  locale: Locale;
  mutationAvailable: boolean;
  onMutate: (input: SharedPremisesMutation) => Promise<MemoryMutationOutcome>;
}>): ReactElement {
  const labels = messages(locale);
  return (
    <section
      className="memory-shared-premises"
      aria-label={labels.memorySharedPremisesTitle}
      data-memory-shared-premises
    >
      <h3 className="memory-chapters-title">{labels.memorySharedPremisesTitle}</h3>
      {entries.length > 0 && <p className="memory-chapters-hint">{labels.memorySharedPremisesHint}</p>}
      {entries.length === 0 ? (
        <p className="memory-chapters-hint" data-memory-shared-premises-empty>
          {labels.memorySharedPremisesEmpty}
        </p>
      ) : (
        entries.map((entry) => (
          <SharedPremisesRow
            key={entry.saveId}
            entry={entry}
            labels={labels}
            mutationAvailable={mutationAvailable}
            onMutate={onMutate}
          />
        ))
      )}
    </section>
  );
}

function SharedPremisesRow({
  entry,
  labels,
  mutationAvailable,
  onMutate,
}: Readonly<{
  entry: MemorySharedPremiseV1;
  labels: Messages;
  mutationAvailable: boolean;
  onMutate: (input: SharedPremisesMutation) => Promise<MemoryMutationOutcome>;
}>): ReactElement {
  const draft = useDraftOverAuthority(`memory.shared-premises.${entry.saveId}`, entry.premisesText ?? "");
  const [refusal, setRefusal] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const refusalId = useId();
  const field = fieldError(refusal, refusalId);
  const run = async (input: SharedPremisesMutation) => {
    if (pending || pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    try {
      const outcome = await onMutate(input);
      if (outcome.kind === "saved") {
        setRefusal(null);
        if (input.operation === "shared_premises_edit") draft.release(draft.value);
      } else {
        const text = outcome.text.trim();
        setRefusal(text.length > 0 ? outcome.text : labels.memorySharedPremisesSaveFailed);
      }
    } catch {
      setRefusal(labels.memorySharedPremisesSaveFailed);
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };
  const unavailableTitle = mutationAvailable ? undefined : labels.memorySharedPremisesEditingUnavailable;
  return (
    <div className="memory-shared-premise" data-memory-shared-premise={entry.saveId}>
      <div className="memory-chapter-head">
        <strong>
          {labels.memorySharedPremisesSaveLabel}: {entry.saveId}
        </strong>
        <span data-shared-premises-origin={entry.origin}>
          {entry.origin === "player"
            ? labels.memorySharedPremisesOriginPlayer
            : labels.memorySharedPremisesOriginHistorian}
        </span>
        <span data-shared-premises-locked={String(entry.playerLocked)}>
          {entry.playerLocked ? labels.memorySharedPremisesLocked : labels.memorySharedPremisesUnlocked}
        </span>
        <span data-shared-premises-paused={String(entry.autoUpdatePaused)}>
          {entry.autoUpdatePaused ? labels.memorySharedPremisesAutoPaused : labels.memorySharedPremisesAutoOn}
        </span>
      </div>
      <label className="msp-field-label">
        {labels.memorySharedPremisesFieldLabel}
        <textarea
          className="form-textarea"
          value={draft.value}
          disabled={pending || !mutationAvailable}
          aria-invalid={field.invalid}
          aria-describedby={field.describedBy}
          onChange={(event) => draft.type(event.target.value)}
        />
      </label>
      {!mutationAvailable && (
        <p className="msp-unavailable-note" role="status">
          {labels.memorySharedPremisesEditingUnavailable}
        </p>
      )}
      {refusal !== null && (
        <p id={field.id} className="msp-field-error" role="alert">
          {refusal}
        </p>
      )}
      <div className="memory-shared-premise-actions">
        <button
          type="button"
          className="small-button"
          disabled={pending || !mutationAvailable || draft.value.trim().length === 0}
          title={unavailableTitle}
          onClick={() => void run({ operation: "shared_premises_edit", saveId: entry.saveId, content: draft.value })}
        >
          {labels.memorySharedPremisesSaveAndLock}
        </button>
        <button
          type="button"
          className="small-button"
          disabled={pending || !mutationAvailable}
          title={unavailableTitle}
          onClick={() =>
            void run({ operation: "shared_premises_lock", saveId: entry.saveId, locked: !entry.playerLocked })
          }
        >
          {entry.playerLocked ? labels.memorySharedPremisesUnlock : labels.memorySharedPremisesLock}
        </button>
        <button
          type="button"
          className="small-button"
          disabled={pending || !mutationAvailable}
          title={unavailableTitle}
          onClick={() =>
            void run({ operation: "shared_premises_pause", saveId: entry.saveId, paused: !entry.autoUpdatePaused })
          }
        >
          {entry.autoUpdatePaused ? labels.memorySharedPremisesResumeAuto : labels.memorySharedPremisesPauseAuto}
        </button>
      </div>
    </div>
  );
}
