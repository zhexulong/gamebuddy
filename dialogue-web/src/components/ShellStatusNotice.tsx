import { AlertTriangle, Check, Copy, FileText, Link2, RefreshCw, Settings, ShieldAlert, X } from "lucide-react";
import { useId } from "react";
import { assertNever } from "../assert-never.js";

export type ShellStatusNoticeKind =
  | "bootstrap_failed_409"
  | "session_renewal_failed"
  | "host_restarting"
  | "attached_external_host"
  | "setup_required";

export interface ShellStatusNoticeCopy {
  readonly eyebrow: string;
  readonly title: string;
  readonly message: string;
}

export interface ShellStatusNoticeLabels {
  readonly notices: Readonly<Record<ShellStatusNoticeKind, ShellStatusNoticeCopy>>;
  readonly causeLabel: string;
  readonly requestIdLabel: string;
  readonly technicalDetailsLabel: string;
  readonly retry: string;
  readonly copyDiagnostic: string;
  readonly diagnosticCopied: string;
  readonly openLogs: string;
  readonly openSettings: string;
  readonly closeView: string;
  readonly restartingProgressAria: string;
}

export type HeadingLevel = "h2" | "h3" | "h4";

export interface ShellStatusNoticeProps {
  readonly kind: ShellStatusNoticeKind;
  readonly copy: ShellStatusNoticeLabels;
  readonly cause?: string | null;
  readonly requestId?: string | null;
  readonly copied?: boolean;
  readonly pendingAction?: string | null;
  readonly headingLevel?: HeadingLevel;
  readonly onRetry?: () => void;
  readonly onCopyDiagnostic?: () => void;
  readonly onOpenLogs?: () => void;
  readonly onOpenSettings?: () => void;
  readonly onCloseView?: () => void;
}

type NoticeTone = "danger" | "warning" | "accent" | "neutral";

const NOTICE_TONE: Readonly<Record<ShellStatusNoticeKind, NoticeTone>> = Object.freeze({
  bootstrap_failed_409: "danger",
  session_renewal_failed: "danger",
  host_restarting: "warning",
  attached_external_host: "warning",
  setup_required: "accent",
});

function NoticeIcon({ kind }: { readonly kind: ShellStatusNoticeKind }) {
  switch (kind) {
    case "bootstrap_failed_409":
      return <AlertTriangle size={18} aria-hidden="true" />;
    case "session_renewal_failed":
      return <ShieldAlert size={18} aria-hidden="true" />;
    case "host_restarting":
      return <RefreshCw size={18} aria-hidden="true" />;
    case "attached_external_host":
      return <Link2 size={18} aria-hidden="true" />;
    case "setup_required":
      return <Settings size={18} aria-hidden="true" />;
    default:
      return assertNever(kind);
  }
}

export function ShellStatusNotice({
  kind,
  copy,
  cause,
  requestId,
  copied = false,
  pendingAction = null,
  headingLevel = "h3",
  onRetry,
  onCopyDiagnostic,
  onOpenLogs,
  onOpenSettings,
  onCloseView,
}: ShellStatusNoticeProps) {
  const titleId = useId();
  const HeadingTag = headingLevel;
  const tone = NOTICE_TONE[kind];
  const notice = copy.notices[kind];
  const isAlert = kind === "bootstrap_failed_409" || kind === "session_renewal_failed";
  const hasCause = cause !== undefined && cause !== null && cause.trim().length > 0;
  const hasRequestId = requestId !== undefined && requestId !== null && requestId.trim().length > 0;
  const showDiagnostics = hasCause || hasRequestId;
  const showRetry = (kind === "bootstrap_failed_409" || kind === "session_renewal_failed") && onRetry !== undefined;
  const showCopy =
    (kind === "bootstrap_failed_409" || kind === "session_renewal_failed") && onCopyDiagnostic !== undefined;
  const showSettings = kind === "setup_required" && onOpenSettings !== undefined;
  const showCloseView = kind === "attached_external_host" && onCloseView !== undefined;
  const showLogs = onOpenLogs !== undefined;
  const hasActions = showRetry || showCopy || showSettings || showCloseView || showLogs;
  const isBusy = pendingAction !== null;

  return (
    <section
      className="ssn-card"
      data-testid="shell-status-notice"
      data-notice-kind={kind}
      data-tone={tone}
      aria-labelledby={titleId}
    >
      <header className="ssn-header">
        <span className="ssn-icon-plate" aria-hidden="true">
          <NoticeIcon kind={kind} />
        </span>
        <div className="ssn-header-copy" role={isAlert ? "alert" : "status"}>
          <span className="ssn-eyebrow">{notice.eyebrow}</span>
          <HeadingTag id={titleId} className="ssn-title">
            {notice.title}
          </HeadingTag>
          <p className="ssn-message">{notice.message}</p>
        </div>
      </header>

      {kind === "host_restarting" && (
        <div
          className="ssn-progress-track"
          data-testid="shell-status-notice-progress"
          role="progressbar"
          aria-label={copy.restartingProgressAria}
        >
          <div className="ssn-progress-bar" />
        </div>
      )}

      {showDiagnostics && (
        <details className="custom-disclosure ssn-details">
          <summary>
            <FileText size={16} aria-hidden="true" />
            <span>{copy.technicalDetailsLabel}</span>
          </summary>
          <dl className="ssn-diagnostics">
            {hasCause && (
              <>
                <dt>{copy.causeLabel}</dt>
                <dd>
                  <code className="ssn-code-chip" data-testid="shell-status-notice-cause">
                    {cause}
                  </code>
                </dd>
              </>
            )}
            {hasRequestId && (
              <>
                <dt>{copy.requestIdLabel}</dt>
                <dd>
                  <code className="ssn-code-chip" data-testid="shell-status-notice-request-id">
                    {requestId}
                  </code>
                </dd>
              </>
            )}
          </dl>
        </details>
      )}

      {hasActions && (
        <div className="ssn-actions" aria-busy={isBusy || undefined}>
          {showSettings && (
            <button
              type="button"
              className="small-button gs-action primary"
              data-testid="shell-status-notice-settings"
              disabled={pendingAction !== null}
              aria-busy={pendingAction === "settings" || undefined}
              onClick={onOpenSettings}
            >
              <Settings size={16} aria-hidden="true" />
              <span>{copy.openSettings}</span>
            </button>
          )}
          {showRetry && (
            <button
              type="button"
              className="small-button gs-action primary"
              data-testid="shell-status-notice-retry"
              disabled={pendingAction !== null}
              aria-busy={pendingAction === "retry" || undefined}
              onClick={onRetry}
            >
              <RefreshCw size={16} aria-hidden="true" />
              <span>{copy.retry}</span>
            </button>
          )}
          {showCopy && (
            <button
              type="button"
              className="small-button gs-action"
              data-testid="shell-status-notice-copy"
              disabled={pendingAction !== null}
              aria-busy={pendingAction === "copy" || undefined}
              onClick={onCopyDiagnostic}
            >
              {copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
              <span>{copied ? copy.diagnosticCopied : copy.copyDiagnostic}</span>
            </button>
          )}
          {showLogs && (
            <button
              type="button"
              className="small-button gs-action"
              data-testid="shell-status-notice-logs"
              disabled={pendingAction !== null}
              aria-busy={pendingAction === "logs" || undefined}
              onClick={onOpenLogs}
            >
              <FileText size={16} aria-hidden="true" />
              <span>{copy.openLogs}</span>
            </button>
          )}
          {showCloseView && (
            <button
              type="button"
              className="small-button gs-action"
              data-testid="shell-status-notice-close-view"
              disabled={pendingAction !== null}
              aria-busy={pendingAction === "close-view" || undefined}
              onClick={onCloseView}
            >
              <X size={16} aria-hidden="true" />
              <span>{copy.closeView}</span>
            </button>
          )}
        </div>
      )}

      {showCopy && (
        <span className="visually-hidden" role="status" data-testid="shell-status-notice-copy-status">
          {copied ? copy.diagnosticCopied : ""}
        </span>
      )}
    </section>
  );
}
