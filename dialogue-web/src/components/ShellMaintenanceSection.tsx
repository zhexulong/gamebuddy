import { type ReactElement, useState } from "react";
import { assertNever } from "../assert-never";
import { GameSurfaceApiError, performShellAction } from "../game-surface-api";
import type { Messages } from "../i18n";
import { SessionRenewalFailedError, type SessionRotationCoordinator } from "./session-rotation-coordinator";

export type ShellMaintenanceAction = "check-update" | "open-diagnostics";

export type ShellMaintenanceFailureState =
  | "unavailable"
  | "not_served"
  | "attached_external_host_active"
  | "network"
  | "failed";

export type ShellMaintenanceFailure = Readonly<{
  state: ShellMaintenanceFailureState;
  code: string | null;
  status: number | null;
}>;

export type ShellMaintenanceNotice =
  | Readonly<{ kind: "busy"; action: ShellMaintenanceAction }>
  | Readonly<{ kind: "result"; action: ShellMaintenanceAction; message: string }>
  | Readonly<{ kind: "attached_external_host_active"; action: ShellMaintenanceAction }>
  | Readonly<{ kind: "error"; action: ShellMaintenanceAction; failure: ShellMaintenanceFailure }>;

export type ShellMaintenanceMessagePart =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "link"; text: string; url: string }>;

const GITHUB_RELEASE_PATTERN = /https:\/\/github\.com\/zhexulong\/gamebuddy\/[^\s<>"']+/giu;
const TRAILING_PUNCTUATION = /[.,;:!?)\]。，；：！？]+$/u;

function isGameBuddyGitHubUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.hostname !== "github.com" || url.port !== "") return null;
    if (!url.pathname.startsWith("/zhexulong/gamebuddy/")) return null;
    return url;
  } catch {
    return null;
  }
}

export function shellMaintenanceMessageParts(message: string): readonly ShellMaintenanceMessagePart[] {
  const parts: ShellMaintenanceMessagePart[] = [];
  let cursor = 0;
  for (const match of message.matchAll(GITHUB_RELEASE_PATTERN)) {
    const raw = match[0];
    const index = match.index ?? 0;
    const candidate = raw.replace(TRAILING_PUNCTUATION, "");
    if (index > cursor) parts.push({ kind: "text", text: message.slice(cursor, index) });
    const url = isGameBuddyGitHubUrl(candidate);
    if (url === null) {
      parts.push({ kind: "text", text: raw });
    } else {
      parts.push({ kind: "link", text: candidate, url: url.href });
      const trailing = raw.slice(candidate.length);
      if (trailing.length > 0) parts.push({ kind: "text", text: trailing });
    }
    cursor = index + raw.length;
  }
  if (cursor < message.length) parts.push({ kind: "text", text: message.slice(cursor) });
  const merged: ShellMaintenanceMessagePart[] = [];
  for (const part of parts) {
    const previous = merged[merged.length - 1];
    if (part.kind === "text" && previous?.kind === "text") {
      merged[merged.length - 1] = { kind: "text", text: previous.text + part.text };
    } else {
      merged.push(part);
    }
  }
  return merged;
}

export function classifyShellMaintenanceError(error: unknown): ShellMaintenanceFailure {
  if (error instanceof GameSurfaceApiError) {
    const state: ShellMaintenanceFailureState =
      error.code === "attached_external_host_active"
        ? "attached_external_host_active"
        : error.status === 503 || error.code === "shell_control_unavailable"
          ? "unavailable"
          : error.status === 404 || error.code === "shell_action_not_found"
            ? "not_served"
            : "failed";
    return { state, code: error.code, status: error.status };
  }
  if (error instanceof SessionRenewalFailedError) {
    return {
      state: error.reason === "network_error" ? "network" : "failed",
      code: error.causeCode ?? error.reason,
      status: null,
    };
  }
  if (error instanceof TypeError) return { state: "network", code: null, status: null };
  return { state: "failed", code: null, status: null };
}

export async function runShellMaintenanceAction(
  action: ShellMaintenanceAction,
  coordinator: SessionRotationCoordinator,
  labels: Messages,
  options: Readonly<{ fetchLike?: typeof fetch }> = {},
): Promise<ShellMaintenanceNotice> {
  try {
    const result = await performShellAction(action, {
      coordinator,
      ...(options.fetchLike === undefined ? {} : { fetchLike: options.fetchLike }),
    });
    if (result.outcome === "attached_external_host_active") {
      return { kind: "attached_external_host_active", action };
    }
    const fallback =
      action === "check-update"
        ? labels.shellMaintenanceUpdateCompleted
        : result.outcome === "accepted"
          ? labels.shellMaintenanceDiagnosticsRequested
          : labels.shellMaintenanceDiagnosticsOpened;
    return { kind: "result", action, message: result.message ?? fallback };
  } catch (error) {
    const failure = classifyShellMaintenanceError(error);
    if (failure.state === "attached_external_host_active") return { kind: "attached_external_host_active", action };
    return { kind: "error", action, failure };
  }
}

export function shellMaintenanceNoticeState(notice: ShellMaintenanceNotice): string {
  if (notice.kind === "busy") return notice.action === "check-update" ? "checking_update" : "opening_diagnostics";
  if (notice.kind === "result") return "completed";
  if (notice.kind === "attached_external_host_active") return "attached_external_host_active";
  return `error_${notice.failure.state}`;
}

export function shellMaintenanceNoticeText(notice: ShellMaintenanceNotice, labels: Messages): string {
  switch (notice.kind) {
    case "busy":
      return notice.action === "check-update"
        ? labels.shellMaintenanceCheckingUpdate
        : labels.shellMaintenanceOpeningDiagnostics;
    case "result":
      return notice.message;
    case "attached_external_host_active":
      return labels.shellMaintenanceAttachedExternalHost;
    case "error":
      switch (notice.failure.state) {
        case "unavailable":
          return labels.shellMaintenanceUnavailable;
        case "not_served":
          return labels.shellMaintenanceNotFound;
        case "network":
          return labels.shellMaintenanceNetwork;
        case "attached_external_host_active":
          return labels.shellMaintenanceAttachedExternalHost;
        case "failed":
          return labels.shellMaintenanceFailed;
        default:
          return assertNever(notice.failure.state);
      }
    default:
      return assertNever(notice);
  }
}

function ShellMaintenanceMessage({ text }: Readonly<{ text: string }>): ReactElement {
  const parts = shellMaintenanceMessageParts(text);
  let cursor = 0;
  const keyed = parts.map((part) => {
    const start = cursor;
    cursor += part.text.length;
    return { key: part.kind === "link" ? `link:${start}:${part.url}` : `text:${start}`, part };
  });
  return (
    <>
      {keyed.map(({ key, part }) =>
        part.kind === "link" ? (
          <a
            key={key}
            className="shell-maintenance-link"
            href={part.url}
            target="_blank"
            rel="noopener noreferrer"
            data-shell-maintenance-link
          >
            {part.text}
          </a>
        ) : (
          <span key={key}>{part.text}</span>
        ),
      )}
    </>
  );
}

export function ShellMaintenanceSection({
  coordinator,
  labels,
}: Readonly<{ coordinator: SessionRotationCoordinator; labels: Messages }>): ReactElement {
  const [notice, setNotice] = useState<ShellMaintenanceNotice | null>(null);
  const [busyAction, setBusyAction] = useState<ShellMaintenanceAction | null>(null);

  const run = (action: ShellMaintenanceAction): void => {
    if (busyAction !== null) return;
    setBusyAction(action);
    setNotice({ kind: "busy", action });
    void (async () => {
      const outcome = await runShellMaintenanceAction(action, coordinator, labels);
      setNotice(outcome);
      setBusyAction(null);
    })();
  };

  const noticeText = notice === null ? "" : shellMaintenanceNoticeText(notice, labels);
  const noticeClass =
    notice === null
      ? "management-settings-hint"
      : notice.kind === "error" || notice.kind === "attached_external_host_active"
        ? "error-banner"
        : notice.kind === "result"
          ? "success-banner"
          : "management-settings-hint";

  return (
    <section className="management-settings-section" aria-label={labels.shellMaintenanceTitle} data-shell-maintenance>
      <h3>{labels.shellMaintenanceTitle}</h3>
      <p className="management-settings-hint">{labels.shellMaintenanceHint}</p>
      <div className="composer-actions">
        <button
          type="button"
          className="small-button"
          data-shell-maintenance-action="check-update"
          disabled={busyAction !== null}
          onClick={() => run("check-update")}
        >
          {busyAction === "check-update" ? labels.shellMaintenanceCheckingUpdate : labels.shellMaintenanceCheckUpdate}
        </button>
        <button
          type="button"
          className="small-button"
          data-shell-maintenance-action="open-diagnostics"
          disabled={busyAction !== null}
          onClick={() => run("open-diagnostics")}
        >
          {busyAction === "open-diagnostics"
            ? labels.shellMaintenanceOpeningDiagnostics
            : labels.shellMaintenanceOpenDiagnostics}
        </button>
      </div>
      {notice !== null && (
        <p
          role="status"
          className={noticeClass}
          data-shell-maintenance-notice
          data-shell-maintenance-state={shellMaintenanceNoticeState(notice)}
          data-shell-maintenance-notice-action={notice.action}
          data-shell-maintenance-error={notice.kind === "error" ? notice.failure.state : undefined}
          data-shell-maintenance-code={notice.kind === "error" ? (notice.failure.code ?? undefined) : undefined}
          data-shell-maintenance-status={notice.kind === "error" ? (notice.failure.status ?? undefined) : undefined}
        >
          {notice.kind === "result" ? <ShellMaintenanceMessage text={noticeText} /> : noticeText}
        </p>
      )}
    </section>
  );
}
