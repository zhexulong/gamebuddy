import type { ReactElement } from "react";
import { assertNever } from "../assert-never";
import type { messages } from "../i18n";
import type { MemoryReadState, MemoryView } from "./management-panels";
import type { MemoryNotebookLabels } from "./memory-notebook-labels";

export function memoryNotebookState(memoryView: MemoryView): MemoryReadState {
  switch (memoryView.kind) {
    case "idle":
      return "unknown";
    case "loading":
      return "loading";
    case "unavailable":
      return "unavailable";
    case "error":
      return "error";
    case "empty":
      return "empty";
    case "ready":
      return "ready";
    default:
      return assertNever(memoryView);
  }
}

export function memoryNotebookReading(
  state: MemoryReadState,
  rows: number,
  notebook: MemoryNotebookLabels,
  loadingText: string,
): Readonly<{ text: string; count: number | null }> {
  switch (state) {
    case "unknown":
      return { text: notebook.unknown, count: null };
    case "loading":
      return { text: loadingText, count: null };
    case "unavailable":
      return { text: notebook.unavailable, count: null };
    case "error":
      return { text: notebook.failed, count: null };
    case "empty":
      return { text: notebook.empty.replace("{{count}}", String(rows)), count: rows };
    case "ready":
      return { text: notebook.count.replace("{{count}}", String(rows)), count: rows };
    default:
      return assertNever(state);
  }
}

export function MemoryCurateButton({
  labels,
  onCurate,
  curating,
  disabled,
  title,
}: Readonly<{
  labels: ReturnType<typeof messages>;
  onCurate: () => void;
  curating: boolean;
  disabled: boolean;
  title?: string;
}>): ReactElement {
  return (
    <button
      type="button"
      className="small-button"
      onClick={onCurate}
      disabled={curating || disabled}
      title={title ?? (disabled ? labels.memoryCurateUnavailable : curating ? labels.memoryCurateRunning : undefined)}
      data-memory-curate-button
    >
      {curating ? labels.memoryCurateRunning : labels.memoryCurateButton}
    </button>
  );
}

export function MemoryCurateAutoToggle({
  labels,
  enabled,
  saving,
  onToggle,
}: Readonly<{
  labels: ReturnType<typeof messages>;
  enabled: boolean;
  saving: boolean;
  onToggle: (enabled: boolean) => void;
}>): ReactElement {
  return (
    <div className="memory-curate-toggle" data-memory-curate-settings>
      <label className="embedding-switch-field" htmlFor="memory-curate-auto-enabled">
        <input
          id="memory-curate-auto-enabled"
          type="checkbox"
          className="embedding-switch"
          {...({ switch: "" } as Record<string, string>)}
          role="switch"
          aria-checked={enabled}
          checked={enabled}
          disabled={saving}
          onChange={(event) => onToggle(event.currentTarget.checked)}
        />
        <span>{labels.memoryCurateAutoLabel}</span>
      </label>
      <p className="management-settings-hint">{labels.memoryCurateAutoHint}</p>
    </div>
  );
}
