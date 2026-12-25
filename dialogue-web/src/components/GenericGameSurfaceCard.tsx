import { AlertTriangle, ChevronRight, Gamepad2, Info, Link2, Settings, X } from "lucide-react";

export type GenericGameSurfaceStatus =
  | "connected"
  | "idle"
  | "active"
  | "stopping"
  | "disconnected"
  | "setup_required"
  | "attached_external_host_active";

export type GenericActionAuthority = "available" | "paused" | "read_only" | "unavailable" | "external_host";

export type ShellOwnership = "spawned" | "attached";

export type EmbeddingStatus = "ready" | "degraded" | "disabled";

export interface GenericGameSurfaceStateV1 {
  readonly integrationId: string;
  readonly displayName: string;
  readonly status: GenericGameSurfaceStatus;
  readonly actionAuthority: GenericActionAuthority;
  readonly capabilities: readonly string[];
  readonly latestOutcome: string | null;
  readonly hasSettings?: boolean;
  readonly shellOwnership?: ShellOwnership;
  readonly embeddingStatus?: EmbeddingStatus;
}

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
  readonly labels: GenericGameSurfaceLabels;
  readonly onOpenSettings?: () => void;
  readonly onCloseView?: () => void;
  readonly detailsDefaultOpen?: boolean;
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
  labels,
  onOpenSettings,
  onCloseView,
  detailsDefaultOpen = false,
}: GenericGameSurfaceCardProps) {
  const tone = STATUS_TONE[status];
  const isAttached = status === "attached_external_host_active" || shellOwnership === "attached";
  const showSettingsAction = hasSettings && onOpenSettings !== undefined;
  const showCloseViewAction = isAttached && onCloseView !== undefined;
  const hasActions = showSettingsAction || showCloseViewAction;
  const outcomeText = latestOutcome !== null && latestOutcome.trim().length > 0 ? latestOutcome : labels.noOutcome;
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
      aria-label={labels.regionAria}
    >
      <header className="gs-card-header">
        <div className="gs-card-identity">
          <span className="gs-icon-plate" aria-hidden="true">
            <Gamepad2 size={18} />
          </span>
          <div className="gs-title-group">
            <h3 className="gs-title">{displayName}</h3>
            <span className="gs-integration-id">{integrationId}</span>
          </div>
        </div>
        <div className="gs-badges">
          <span className="gs-status-pill" data-testid="generic-game-status-pill" data-status={status}>
            <span className="gs-status-dot" aria-hidden="true" />
            <span>{labels.statusLabels[status]}</span>
          </span>
          {isAttached && (
            <span className="gs-ownership-badge" data-testid="generic-game-ownership-badge">
              <Link2 size={12} aria-hidden="true" />
              <span>{labels.attachedHostBadge}</span>
            </span>
          )}
        </div>
      </header>

      <dl className="gs-facts">
        <div className="gs-fact">
          <dt>{labels.authorityLabel}</dt>
          <dd data-testid="generic-game-authority">{labels.authorityLabels[actionAuthority]}</dd>
        </div>
        <div className="gs-fact">
          <dt>{labels.latestOutcomeLabel}</dt>
          <dd className={outcomeMuted ? "gs-fact-muted" : undefined} data-testid="generic-game-outcome">
            {outcomeText}
          </dd>
        </div>
      </dl>

      {isAttached && (
        <div className="gs-callout" data-tone="warning" role="status" data-testid="generic-game-attached-notice">
          <Link2 className="gs-callout-icon" size={16} aria-hidden="true" />
          <p className="gs-callout-text">{labels.attachedHostNote}</p>
        </div>
      )}

      {status === "setup_required" && (
        <div className="gs-callout" data-tone="accent" role="status" data-testid="generic-game-setup-notice">
          <Settings className="gs-callout-icon" size={16} aria-hidden="true" />
          <p className="gs-callout-text">{labels.setupRequiredNote}</p>
        </div>
      )}

      {embeddingStatus === "degraded" && (
        <div className="gs-callout" data-tone="warning" role="status" data-testid="generic-game-embedding-notice">
          <AlertTriangle className="gs-callout-icon" size={16} aria-hidden="true" />
          <p className="gs-callout-text">{labels.embeddingDegradedNote}</p>
        </div>
      )}

      {embeddingStatus === "disabled" && (
        <div className="gs-callout" data-tone="neutral" role="status" data-testid="generic-game-embedding-notice">
          <Info className="gs-callout-icon" size={16} aria-hidden="true" />
          <p className="gs-callout-text">{labels.embeddingDisabledNote}</p>
        </div>
      )}

      <div className="gs-capabilities-section">
        <p className="gs-section-label">{labels.capabilitiesLabel}</p>
        {capabilities.length === 0 ? (
          <p className="gs-capabilities-empty" data-testid="generic-game-capabilities-empty">
            {labels.noCapabilities}
          </p>
        ) : (
          <ul className="gs-capabilities" data-testid="generic-game-capabilities">
            {capabilities.map((capability) => (
              <li className="gs-capability-chip" key={capability}>
                {labels.formatCapability ? labels.formatCapability(capability) : capability}
              </li>
            ))}
          </ul>
        )}
      </div>

      {hasActions && (
        <div className="gs-actions">
          {showSettingsAction && (
            <button
              type="button"
              className={
                status === "setup_required" ? "small-button primary gs-action primary" : "small-button gs-action"
              }
              data-testid="generic-game-open-settings"
              onClick={onOpenSettings}
            >
              <Settings size={16} aria-hidden="true" />
              <span>{labels.openSettings}</span>
            </button>
          )}
          {showCloseViewAction && (
            <button
              type="button"
              className="small-button gs-action"
              data-testid="generic-game-close-view"
              onClick={onCloseView}
            >
              <X size={16} aria-hidden="true" />
              <span>{labels.closeView}</span>
            </button>
          )}
        </div>
      )}

      <details
        className="custom-disclosure gs-details"
        data-testid="generic-game-details"
        open={detailsDefaultOpen ? true : undefined}
      >
        <summary className="gs-details-summary">
          <ChevronRight className="gs-details-chevron" size={16} aria-hidden="true" />
          <span>{labels.technicalDetailsLabel}</span>
        </summary>
        <dl className="gs-detail-list">
          <dt>{labels.integrationIdLabel}</dt>
          <dd>
            <code className="gs-code">{integrationId}</code>
          </dd>
          <dt>{labels.statusLabel}</dt>
          <dd>{labels.statusLabels[status]}</dd>
          <dt>{labels.authorityLabel}</dt>
          <dd>{labels.authorityLabels[actionAuthority]}</dd>
          {shellOwnership !== undefined && (
            <>
              <dt>{labels.shellOwnershipLabel}</dt>
              <dd>{labels.shellOwnershipLabels[shellOwnership]}</dd>
            </>
          )}
          {embeddingStatus !== undefined && (
            <>
              <dt>{labels.embeddingStatusLabel}</dt>
              <dd>{labels.embeddingStatusLabels[embeddingStatus]}</dd>
            </>
          )}
          <dt>{labels.capabilityCountLabel}</dt>
          <dd>{capabilities.length}</dd>
        </dl>
      </details>
    </section>
  );
}
