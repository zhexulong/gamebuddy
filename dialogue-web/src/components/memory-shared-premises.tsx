import { type ReactElement, useState } from "react";
import type { Locale } from "../i18n";
import type { MemorySharedPremiseV1 } from "../management-pipeline-api";
import { fieldError } from "./field-error";
import { useDraftOverAuthority } from "./surface-drafts";

export type MemoryMutationOutcome = Readonly<{ kind: "saved" }> | Readonly<{ kind: "refused"; text: string }>;

type SharedPremisesMutation =
  | Readonly<{ operation: "shared_premises_edit"; saveId: string; content: string }>
  | Readonly<{ operation: "shared_premises_pause"; saveId: string; paused: boolean }>
  | Readonly<{ operation: "shared_premises_lock"; saveId: string; locked: boolean }>;

/**
 * Per-(Continuity x save) shared premises: visible in the Memory surface so the player can read,
 * edit and lock what the companion treats as shared ground for one save, and can pause automatic
 * rewriting without editing the text.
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
  const zh = locale === "zh-CN";
  return (
    <section
      className="memory-shared-premises"
      aria-label={zh ? "共同约定" : "Shared promises"}
      data-memory-shared-premises
    >
      <h3 className="memory-chapters-title">{zh ? "共同约定" : "Shared promises"}</h3>
      <p className="memory-chapters-hint">
        {zh
          ? "绑定 Continuity × 存档：每份存档各有一条共同约定；改动后以你的文字为准（已锁定），自动改写可单独暂停。"
          : "Bound to this Continuity × one save: each save carries its own shared promise. Your edit becomes authoritative (locked); automatic rewrites can be paused separately."}
      </p>
      {entries.length === 0 ? (
        <p className="memory-chapters-hint" data-memory-shared-premises-empty>
          {zh ? "这份连续性还没有存档级共同约定。" : "No save-bound shared promise exists for this continuity yet."}
        </p>
      ) : (
        entries.map((entry) => (
          <SharedPremisesRow
            key={entry.saveId}
            entry={entry}
            zh={zh}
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
  zh,
  mutationAvailable,
  onMutate,
}: Readonly<{
  entry: MemorySharedPremiseV1;
  zh: boolean;
  mutationAvailable: boolean;
  onMutate: (input: SharedPremisesMutation) => Promise<MemoryMutationOutcome>;
}>): ReactElement {
  const draft = useDraftOverAuthority(`memory.shared-premises.${entry.saveId}`, entry.premisesText ?? "");
  const [refusal, setRefusal] = useState<string | null>(null);
  const field = fieldError(refusal, `memory-shared-premise-refusal-${entry.saveId}`);
  const run = async (input: SharedPremisesMutation) => {
    const outcome = await onMutate(input);
    setRefusal(outcome.kind === "saved" ? null : (outcome.text ?? (zh ? "保存失败" : "Save failed")));
    if (outcome.kind === "saved" && input.operation === "shared_premises_edit") draft.release(draft.value);
  };
  return (
    <div className="memory-shared-premise" data-memory-shared-premise={entry.saveId}>
      <div className="memory-chapter-head">
        <strong>
          {zh ? "存档" : "Save"}: {entry.saveId}
        </strong>
        <span data-shared-premises-origin={entry.origin}>
          {entry.origin === "player" ? (zh ? "由你定" : "Player word") : zh ? "历史学家整理" : "Historian"}
        </span>
        <span data-shared-premises-locked={String(entry.playerLocked)}>
          {entry.playerLocked ? (zh ? "已锁定" : "Locked") : zh ? "未锁定" : "Unlocked"}
        </span>
        <span data-shared-premises-paused={String(entry.autoUpdatePaused)}>
          {entry.autoUpdatePaused
            ? zh
              ? "自动改写已暂停"
              : "Auto-update paused"
            : zh
              ? "自动改写开启"
              : "Auto-update on"}
        </span>
      </div>
      <label className="field-label">
        {zh ? "共同约定正文" : "Shared promise text"}
        <textarea
          className="form-textarea"
          value={draft.value}
          disabled={!mutationAvailable}
          aria-label={zh ? `共同约定：${entry.saveId}` : `Shared promise: ${entry.saveId}`}
          aria-invalid={field.invalid}
          aria-describedby={field.describedBy}
          onChange={(event) => draft.type(event.target.value)}
        />
      </label>
      {refusal !== null && (
        <p id={field.id} className="field-error" role="alert">
          {refusal}
        </p>
      )}
      <div className="memory-shared-premise-actions">
        <button
          type="button"
          className="small-button"
          disabled={!mutationAvailable || draft.value.trim().length === 0}
          title={mutationAvailable ? undefined : zh ? "当前不可修改" : "Editing is unavailable"}
          onClick={() => void run({ operation: "shared_premises_edit", saveId: entry.saveId, content: draft.value })}
        >
          {zh ? "保存约定并锁定" : "Save promise & lock"}
        </button>
        <button
          type="button"
          className="small-button"
          disabled={!mutationAvailable}
          title={mutationAvailable ? undefined : zh ? "当前不可修改" : "Editing is unavailable"}
          onClick={() =>
            void run({ operation: "shared_premises_lock", saveId: entry.saveId, locked: !entry.playerLocked })
          }
        >
          {entry.playerLocked ? (zh ? "解锁" : "Unlock") : zh ? "锁定" : "Lock"}
        </button>
        <button
          type="button"
          className="small-button"
          disabled={!mutationAvailable}
          title={mutationAvailable ? undefined : zh ? "当前不可修改" : "Editing is unavailable"}
          onClick={() =>
            void run({ operation: "shared_premises_pause", saveId: entry.saveId, paused: !entry.autoUpdatePaused })
          }
        >
          {entry.autoUpdatePaused
            ? zh
              ? "恢复自动改写"
              : "Resume auto-update"
            : zh
              ? "暂停自动改写"
              : "Pause auto-update"}
        </button>
      </div>
    </div>
  );
}
