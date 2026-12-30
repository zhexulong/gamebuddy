import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { formatClientDiagnosticsText, getClientDiagnostics } from "../client-diagnostics";
import { writeTextToClipboard } from "../clipboard";
import type { Messages } from "../i18n";

const DESKTOP_LOG_PATH = "logs/desktop.log";
const HOST_DIAGNOSTICS_LOG_PATH = "logs/host-diagnostics.jsonl";

export function ClientDiagnosticsDisclosure({ labels }: Readonly<{ labels: Messages }>) {
  const [copyNotice, setCopyNotice] = useState<"copied" | "failed" | null>(null);
  const [, setOpenRevision] = useState(0);
  const entries = getClientDiagnostics();
  const logHint = labels.clientDiagnosticsLogHint
    .replace("{{desktopLog}}", DESKTOP_LOG_PATH)
    .replace("{{hostLog}}", HOST_DIAGNOSTICS_LOG_PATH);

  const handleCopy = (): void => {
    void writeTextToClipboard(formatClientDiagnosticsText()).then((copied) => {
      setCopyNotice(copied ? "copied" : "failed");
    });
  };

  return (
    <div className="problem-diagnostics" data-testid="client-diagnostics">
      <details
        className="game-diagnostics custom-disclosure"
        data-testid="client-diagnostics-disclosure"
        onToggle={(event) => {
          if (event.currentTarget.open) setOpenRevision((revision) => revision + 1);
        }}
      >
        <summary className="game-diagnostics-summary">
          <ChevronRight className="game-diagnostics-chevron" size={16} aria-hidden="true" />
          {labels.clientDiagnosticsTitle}
        </summary>
        <p className="game-diagnostics-note" data-testid="client-diagnostics-log-hint">
          {logHint}
        </p>
        {entries.length === 0 ? (
          <p className="game-diagnostics-note" data-testid="client-diagnostics-empty">
            {labels.clientDiagnosticsEmpty}
          </p>
        ) : (
          <pre
            className="game-diagnostics-json"
            data-testid="client-diagnostics-json"
            aria-label={labels.clientDiagnosticsJson}
            tabIndex={0}
          >
            <code>{JSON.stringify(entries, null, 2)}</code>
          </pre>
        )}
      </details>
      <div className="composer-actions">
        <button type="button" className="small-button" data-testid="client-diagnostics-copy" onClick={handleCopy}>
          {labels.clientDiagnosticsCopy}
        </button>
        <span
          className="management-settings-hint"
          role="status"
          data-testid="client-diagnostics-copy-status"
          data-copy-notice={copyNotice ?? undefined}
        >
          {copyNotice === "copied"
            ? labels.clientDiagnosticsCopied
            : copyNotice === "failed"
              ? labels.clientDiagnosticsCopyFailed
              : ""}
        </span>
      </div>
    </div>
  );
}
