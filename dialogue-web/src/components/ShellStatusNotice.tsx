import { AlertTriangle, Check, Copy, FileText, Link2, RefreshCw, Settings, ShieldAlert, X } from "lucide-react";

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
  readonly retry: string;
  readonly copyDiagnostic: string;
  readonly diagnosticCopied: string;
  readonly openLogs: string;
  readonly openSettings: string;
  readonly closeView: string;
  readonly restartingProgressAria: string;
}

export interface ShellStatusNoticeProps {
  readonly kind: ShellStatusNoticeKind;
  readonly labels: ShellStatusNoticeLabels;
  readonly cause?: string | null;
  readonly requestId?: string | null;
  readonly copied?: boolean;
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

function assertNever(value: never): never {
  throw new Error(`unexpected_notice_kind:${String(value)}`);
}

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
  labels,
  cause,
  requestId,
  copied = false,
  onRetry,
  onCopyDiagnostic,
  onOpenLogs,
  onOpenSettings,
  onCloseView,
}: ShellStatusNoticeProps) {
  const tone = NOTICE_TONE[kind];
  const copy = labels.notices[kind];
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

  return (
    <section
      className="ssn-card"
      data-testid="shell-status-notice"
      data-notice-kind={kind}
      data-tone={tone}
      role={isAlert ? "alert" : "status"}
      aria-live={isAlert ? "assertive" : "polite"}
    >
      <header className="ssn-header">
        <span className="ssn-icon-plate" aria-hidden="true">
          <NoticeIcon kind={kind} />
        </span>
        <div className="ssn-header-copy">
          <span className="ssn-eyebrow">{copy.eyebrow}</span>
          <h3 className="ssn-title">{copy.title}</h3>
          <p className="ssn-message">{copy.message}</p>
        </div>
      </header>

      {kind === "host_restarting" && (
        <div
          className="ssn-progress-track"
          data-testid="shell-status-notice-progress"
          role="progressbar"
          aria-label={labels.restartingProgressAria}
        >
          <div className="ssn-progress-bar" />
        </div>
      )}

      {showDiagnostics && (
        <dl className="ssn-diagnostics">
          {hasCause && (
            <>
              <dt>{labels.causeLabel}</dt>
              <dd>
                <code className="ssn-code-chip" data-testid="shell-status-notice-cause">
                  {cause}
                </code>
              </dd>
            </>
          )}
          {hasRequestId && (
            <>
              <dt>{labels.requestIdLabel}</dt>
              <dd>
                <code className="ssn-code-chip" data-testid="shell-status-notice-request-id">
                  {requestId}
                </code>
              </dd>
            </>
          )}
        </dl>
      )}

      {hasActions && (
        <div className="ssn-actions">
          {showSettings && (
            <button
              type="button"
              className="small-button primary gs-action primary"
              data-testid="shell-status-notice-settings"
              onClick={onOpenSettings}
            >
              <Settings size={16} aria-hidden="true" />
              <span>{labels.openSettings}</span>
            </button>
          )}
          {showRetry && (
            <button
              type="button"
              className="small-button primary gs-action primary"
              data-testid="shell-status-notice-retry"
              onClick={onRetry}
            >
              <RefreshCw size={16} aria-hidden="true" />
              <span>{labels.retry}</span>
            </button>
          )}
          {showCopy && (
            <button
              type="button"
              className="small-button gs-action"
              data-testid="shell-status-notice-copy"
              onClick={onCopyDiagnostic}
            >
              {copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
              <span>{copied ? labels.diagnosticCopied : labels.copyDiagnostic}</span>
            </button>
          )}
          {showLogs && (
            <button
              type="button"
              className="small-button gs-action"
              data-testid="shell-status-notice-logs"
              onClick={onOpenLogs}
            >
              <FileText size={16} aria-hidden="true" />
              <span>{labels.openLogs}</span>
            </button>
          )}
          {showCloseView && (
            <button
              type="button"
              className="small-button gs-action"
              data-testid="shell-status-notice-close-view"
              onClick={onCloseView}
            >
              <X size={16} aria-hidden="true" />
              <span>{labels.closeView}</span>
            </button>
          )}
        </div>
      )}
    </section>
  );
}
