import { AlertTriangle, ChevronRight, Gamepad2, Info, Link2, Settings, X } from "lucide-react";
import { useState } from "react";
import type { HeadingLevel } from "./ShellStatusNotice.js";
import type {
  EmbeddingStatus,
  GenericActionAuthority,
  GenericGameSurfaceStateV1,
  GenericGameSurfaceStatus,
  ShellOwnership,
} from "../game-surface-types.js";

export type {
  EmbeddingStatus,
  GenericActionAuthority,
  GenericGameSurfaceStateV1,
  GenericGameSurfaceStatus,
  ShellOwnership,
} from "../game-surface-types.js";

export interface GenericGameSurfaceLabels {
  readonly regionAria: string;
  readonly statusLabels: Readonly<Record<GenericGameSurfaceStatus, string>>;
  readonly authorityLabel: string;
  readonly authorityLabels: Readonly<Record<GenericActionAuthority, string>>;
  readonly latestOutcomeLabel: string;
  readonly noOutcome: string;
  readonly capabilitiesLabel: string;
  readonly noCapabilities: string;
  readonly formatCapability?: (capability: string) => string;
  readonly openSettings: string;
  readonly closeView: string;
  readonly attachedHostBadge: string;
  readonly attachedHostNote: string;
  readonly setupRequiredNote: string;
  readonly embeddingDegradedNote: string;
  readonly embeddingDisabledNote: string;
  readonly technicalDetailsLabel: string;
  readonly integrationIdLabel: string;
  readonly statusLabel: string;
  readonly shellOwnershipLabel: string;
  readonly shellOwnershipLabels: Readonly<Record<ShellOwnership, string>>;
  readonly embeddingStatusLabel: string;
  readonly embeddingStatusLabels: Readonly<Record<EmbeddingStatus, string>>;
  readonly capabilityCountLabel: string;
}

export interface GenericGameSurfaceCardProps extends GenericGameSurfaceStateV1 {
  readonly copy: GenericGameSurfaceLabels;
  readonly onOpenSettings?: () => void;
  readonly onCloseView?: () => void;
  readonly detailsDefaultOpen?: boolean;
  readonly pendingAction?: string | null;
  readonly headingLevel?: HeadingLevel;
}

type SurfaceTone = "active" | "connected" | "idle" | "warning" | "danger" | "accent" | "neutral";

const STATUS_TONE: Readonly<Record<GenericGameSurfaceStatus, SurfaceTone>> = Object.freeze({
  active: "active",
  connected: "connected",
  idle: "idle",
  stopping: "warning",
  disconnected: "neutral",
  setup_required: "accent",
  attached_external_host_active: "warning",
});

export function GenericGameSurfaceCard({
  integrationId,
  displayName,
  status,
  actionAuthority,
  capabilities,
  latestOutcome,
  hasSettings = false,
  shellOwnership,
  embeddingStatus,
  copy,
  onOpenSettings,
  onCloseView,
  detailsDefaultOpen = false,
  pendingAction = null,
  headingLevel = "h3",
}: GenericGameSurfaceCardProps) {
  const [detailsOpen, setDetailsOpen] = useState(() => Boolean(detailsDefaultOpen));
  const tone = STATUS_TONE[status];
  const HeadingTag = headingLevel;
  const isAttached = status === "attached_external_host_active" || shellOwnership === "attached";
  const showSetupCallout = status === "setup_required";
  const showEmbeddingDegraded = embeddingStatus === "degraded";
  const showEmbeddingDisabled = embeddingStatus === "disabled";
  const hasCallouts = isAttached || showSetupCallout || showEmbeddingDegraded || showEmbeddingDisabled;
  const uniqueCapabilities = [...new Set(capabilities)];
  const showSettingsAction = hasSettings && onOpenSettings !== undefined;
  const showCloseViewAction = isAttached && onCloseView !== undefined;
  const hasActions = showSettingsAction || showCloseViewAction;
  const isBusy = pendingAction !== null;
  const outcomeText = latestOutcome !== null && latestOutcome.trim().length > 0 ? latestOutcome : copy.noOutcome;
  const outcomeMuted = latestOutcome === null || latestOutcome.trim().length === 0;

  return (
    <section
      className="gs-card"
      data-testid="generic-game-surface-card"
      data-integration-id={integrationId}
      data-status={status}
      data-tone={tone}
      data-shell-ownership={shellOwnership}
      data-embedding-status={embeddingStatus}
      aria-label={copy.regionAria}
    >
      <header className="gs-card-header">
        <div className="gs-card-identity">
          <span className="gs-icon-plate" aria-hidden="true">
            <Gamepad2 size={18} />
          </span>
          <div className="gs-title-group">
            <HeadingTag className="gs-title">{displayName}</HeadingTag>
          </div>
        </div>
        <div className="gs-badges">
          <span className="gs-status-pill" data-testid="generic-game-status-pill" data-status={status}>
            <span className="gs-status-dot" aria-hidden="true" />
            <span>{copy.statusLabels[status]}</span>
          </span>
          {isAttached && (
            <span className="gs-ownership-badge" data-testid="generic-game-ownership-badge">
              <Link2 size={12} aria-hidden="true" />
              <span>{copy.attachedHostBadge}</span>
            </span>
          )}
        </div>
      </header>

      <dl className="gs-facts">
        <div className="gs-fact">
          <dt>{copy.authorityLabel}</dt>
          <dd data-testid="generic-game-authority">{copy.authorityLabels[actionAuthority]}</dd>
        </div>
        <div className="gs-fact">
          <dt>{copy.latestOutcomeLabel}</dt>
          <dd className={outcomeMuted ? "gs-fact-muted" : undefined} data-testid="generic-game-outcome">
            {outcomeText}
          </dd>
        </div>
      </dl>

      {hasCallouts && (
        <div className="gs-callouts" role="status" aria-live="polite">
          {isAttached && (
            <div className="gs-callout" data-tone="warning" data-testid="generic-game-attached-notice">
              <Link2 className="gs-callout-icon" size={16} aria-hidden="true" />
              <p className="gs-callout-text">{copy.attachedHostNote}</p>
            </div>
          )}

          {showSetupCallout && (
            <div className="gs-callout" data-tone="accent" data-testid="generic-game-setup-notice">
              <Settings className="gs-callout-icon" size={16} aria-hidden="true" />
              <p className="gs-callout-text">{copy.setupRequiredNote}</p>
            </div>
          )}

          {showEmbeddingDegraded && (
            <div className="gs-callout" data-tone="warning" data-testid="generic-game-embedding-notice">
              <AlertTriangle className="gs-callout-icon" size={16} aria-hidden="true" />
              <p className="gs-callout-text">{copy.embeddingDegradedNote}</p>
            </div>
          )}

          {showEmbeddingDisabled && (
            <div className="gs-callout" data-tone="neutral" data-testid="generic-game-embedding-notice">
              <Info className="gs-callout-icon" size={16} aria-hidden="true" />
              <p className="gs-callout-text">{copy.embeddingDisabledNote}</p>
            </div>
          )}
        </div>
      )}

      <div className="gs-capabilities-section">
        <p className="gs-section-label">{copy.capabilitiesLabel}</p>
        {uniqueCapabilities.length === 0 ? (
          <p className="gs-capabilities-empty" data-testid="generic-game-capabilities-empty">
            {copy.noCapabilities}
          </p>
        ) : (
          <ul className="gs-capabilities" data-testid="generic-game-capabilities">
            {uniqueCapabilities.map((capability) => (
              <li className="gs-capability-chip" key={capability}>
                {copy.formatCapability ? copy.formatCapability(capability) : capability}
              </li>
            ))}
          </ul>
        )}
      </div>

      {hasActions && (
        <div className="gs-actions" aria-busy={isBusy || undefined}>
          {showSettingsAction && (
            <button
              type="button"
              className={status === "setup_required" ? "small-button gs-action primary" : "small-button gs-action"}
              data-testid="generic-game-open-settings"
              disabled={pendingAction !== null}
              aria-busy={pendingAction === "settings" || undefined}
              onClick={onOpenSettings}
            >
              <Settings size={16} aria-hidden="true" />
              <span>{copy.openSettings}</span>
            </button>
          )}
          {showCloseViewAction && (
            <button
              type="button"
              className="small-button gs-action"
              data-testid="generic-game-close-view"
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

      <details
        className="custom-disclosure gs-details"
        data-testid="generic-game-details"
        open={detailsOpen}
        onToggle={(event) => setDetailsOpen(event.currentTarget.open)}
      >
        <summary className="gs-details-summary">
          <ChevronRight className="gs-details-chevron" size={16} aria-hidden="true" />
          <span>{copy.technicalDetailsLabel}</span>
        </summary>
        <dl className="gs-detail-list">
          <dt>{copy.integrationIdLabel}</dt>
          <dd>
            <code className="gs-code">{integrationId}</code>
          </dd>
          <dt>{copy.statusLabel}</dt>
          <dd>{copy.statusLabels[status]}</dd>
          <dt>{copy.authorityLabel}</dt>
          <dd>{copy.authorityLabels[actionAuthority]}</dd>
          {shellOwnership !== undefined && (
            <>
              <dt>{copy.shellOwnershipLabel}</dt>
              <dd>{copy.shellOwnershipLabels[shellOwnership]}</dd>
            </>
          )}
          {embeddingStatus !== undefined && (
            <>
              <dt>{copy.embeddingStatusLabel}</dt>
              <dd>{copy.embeddingStatusLabels[embeddingStatus]}</dd>
            </>
          )}
          <dt>{copy.capabilityCountLabel}</dt>
          <dd>{uniqueCapabilities.length}</dd>
        </dl>
      </details>
    </section>
  );
}
