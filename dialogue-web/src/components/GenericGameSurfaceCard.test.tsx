import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import {
  GenericGameSurfaceCard,
  type GenericGameSurfaceLabels,
  type GenericGameSurfaceStatus,
} from "./GenericGameSurfaceCard";
import { ShellStatusNotice, type ShellStatusNoticeKind, type ShellStatusNoticeLabels } from "./ShellStatusNotice";

const HERE = dirname(fileURLToPath(import.meta.url));
const SURFACE_LABELS: GenericGameSurfaceLabels = {
  regionAria: "Game integration status",
  statusLabels: {
    connected: "Connected",
    idle: "Idle",
    active: "Active",
    stopping: "Stopping",
    disconnected: "Disconnected",
    setup_required: "Setup required",
    attached_external_host_active: "External session active",
  },
  authorityLabel: "Action authority",
  authorityLabels: {
    available: "Available",
    paused: "Paused",
    read_only: "Read only",
    unavailable: "Unavailable",
    external_host: "Managed externally",
  },
  latestOutcomeLabel: "Latest outcome",
  noOutcome: "No recent outcome",
  capabilitiesLabel: "Capabilities",
  noCapabilities: "No capabilities advertised",
  formatCapability: (capability) => `Cap:${capability}`,
  openSettings: "Open settings",
  closeView: "Close view",
  attachedHostBadge: "External process",
  attachedHostNote: "Closing this view leaves the external process running.",
  setupRequiredNote: "Complete integration settings before enabling companion actions.",
  embeddingDegradedNote: "Local semantic indexing is running in fallback mode.",
  embeddingDisabledNote: "Local semantic indexing is disabled.",
  technicalDetailsLabel: "Technical details",
  integrationIdLabel: "Integration ID",
  statusLabel: "Status",
  shellOwnershipLabel: "Ownership",
  shellOwnershipLabels: {
    spawned: "Managed by app",
    attached: "Attached externally",
  },
  embeddingStatusLabel: "Local indexing",
  embeddingStatusLabels: {
    ready: "Ready",
    degraded: "Degraded",
    disabled: "Disabled",
  },
  capabilityCountLabel: "Capability count",
};

const NOTICE_LABELS: ShellStatusNoticeLabels = {
  notices: {
    bootstrap_failed_409: {
      eyebrow: "Startup conflict",
      title: "Unable to attach cleanly",
      message: "Another startup attempt left a conflicting state. Review the code and retry or open logs.",
    },
    session_renewal_failed: {
      eyebrow: "Access paused",
      title: "Session could not be renewed",
      message: "Controls are paused to stay safe instead of showing an empty screen. Retry to reconnect.",
    },
    host_restarting: {
      eyebrow: "Restarting",
      title: "AI authority restarting",
      message: "Actions are briefly paused while the background service comes back.",
    },
    attached_external_host: {
      eyebrow: "External mode",
      title: "Connected to an external service",
      message: "Closing or updating this window will not stop the external service.",
    },
    setup_required: {
      eyebrow: "Configuration needed",
      title: "Finish setup to continue",
      message: "Open settings to configure this integration.",
    },
  },
  causeLabel: "Cause code",
  requestIdLabel: "Request ID",
  technicalDetailsLabel: "Technical details",
  retry: "Retry",
  copyDiagnostic: "Copy diagnostic",
  diagnosticCopied: "Copied",
  openLogs: "Open logs",
  openSettings: "Open settings",
  closeView: "Close view",
  restartingProgressAria: "Restart in progress",
};

const ALL_STATUSES: readonly GenericGameSurfaceStatus[] = [
  "connected",
  "idle",
  "active",
  "stopping",
  "disconnected",
  "setup_required",
  "attached_external_host_active",
];

const FORBIDDEN_GAME_TERMS = /\b(stardew|pelican|farmhand|smapi|junimo|joja|valley|pierre|haley|abigail)\b/iu;
const noop = () => undefined;

void test("GenericGameSurfaceCard renders every status variant with localized labels and data hooks", () => {
  for (const status of ALL_STATUSES) {
    const html = renderToStaticMarkup(
      <GenericGameSurfaceCard
        integrationId="demo-sim"
        displayName="Demo Sandbox"
        status={status}
        actionAuthority="available"
        capabilities={["observe", "suggest"]}
        latestOutcome="Observed lobby state"
        copy={SURFACE_LABELS}
      />,
    );
    assert.match(html, new RegExp(`data-status="${status}"`, "u"));
    assert.ok(html.includes(SURFACE_LABELS.statusLabels[status]), `missing label for ${status}`);
    assert.ok(html.includes("Demo Sandbox"));
    assert.ok(html.includes("Cap:observe"));
    assert.ok(html.includes("Cap:suggest"));
    assert.match(html, /<details class="custom-disclosure gs-details"/u);
    assert.ok(!html.includes('class="gs-integration-id"'), "raw integrationId belongs inside technical details");
    assert.ok(html.includes('<code class="gs-code">demo-sim</code>'));
    assert.doesNotMatch(html, FORBIDDEN_GAME_TERMS);
  }
});

void test("GenericGameSurfaceCard handles attached external host ownership and close-view action", () => {
  const html = renderToStaticMarkup(
    <GenericGameSurfaceCard
      integrationId="demo-sim"
      displayName="Demo Sandbox"
      status="attached_external_host_active"
      actionAuthority="external_host"
      capabilities={[]}
      latestOutcome={null}
      shellOwnership="attached"
      onCloseView={noop}
      copy={SURFACE_LABELS}
    />,
  );
  assert.ok(html.includes('data-testid="generic-game-ownership-badge"'));
  assert.ok(html.includes('data-testid="generic-game-attached-notice"'));
  assert.ok(html.includes('data-testid="generic-game-close-view"'));
  assert.ok(html.includes(SURFACE_LABELS.noOutcome));
  assert.ok(html.includes(SURFACE_LABELS.noCapabilities));
  assert.ok(html.includes(SURFACE_LABELS.shellOwnershipLabels.attached));
  assert.doesNotMatch(html, FORBIDDEN_GAME_TERMS);
});

void test("GenericGameSurfaceCard renders settings action only when hasSettings and callback are provided", () => {
  const hidden = renderToStaticMarkup(
    <GenericGameSurfaceCard
      integrationId="demo-sim"
      displayName="Demo Sandbox"
      status="setup_required"
      actionAuthority="unavailable"
      capabilities={[]}
      latestOutcome={null}
      hasSettings={false}
      onOpenSettings={noop}
      copy={SURFACE_LABELS}
    />,
  );
  assert.ok(!hidden.includes('data-testid="generic-game-open-settings"'));
  assert.ok(hidden.includes('data-testid="generic-game-setup-notice"'));

  const visible = renderToStaticMarkup(
    <GenericGameSurfaceCard
      integrationId="demo-sim"
      displayName="Demo Sandbox"
      status="setup_required"
      actionAuthority="unavailable"
      capabilities={[]}
      latestOutcome={null}
      hasSettings={true}
      onOpenSettings={noop}
      copy={SURFACE_LABELS}
    />,
  );
  assert.ok(visible.includes('data-testid="generic-game-open-settings"'));
  assert.ok(visible.includes('class="small-button gs-action primary"'));
  assert.ok(!visible.includes("primary gs-action primary"));
});

void test("GenericGameSurfaceCard deduplicates capabilities, supports headingLevel/pendingAction/detailsDefaultOpen, and consolidates status callouts", () => {
  const html = renderToStaticMarkup(
    <GenericGameSurfaceCard
      integrationId="demo-sim"
      displayName="Demo Sandbox"
      status="setup_required"
      actionAuthority="external_host"
      shellOwnership="attached"
      embeddingStatus="degraded"
      capabilities={["observe", "suggest", "observe"]}
      latestOutcome={null}
      hasSettings={true}
      headingLevel="h2"
      pendingAction="settings"
      detailsDefaultOpen={true}
      onOpenSettings={noop}
      onCloseView={noop}
      copy={SURFACE_LABELS}
    />,
  );
  assert.match(html, /<h2 class="gs-title">Demo Sandbox<\/h2>/u);
  assert.equal((html.match(/role="status"/gu) ?? []).length, 1);
  assert.equal((html.match(/class="gs-capability-chip"/gu) ?? []).length, 2);
  assert.match(html, /<dd>2<\/dd>/u);
  assert.match(html, /<details class="custom-disclosure gs-details"[^>]*open=""/u);
  assert.match(html, /data-testid="generic-game-open-settings"[^>]*disabled=""[^>]*aria-busy="true"/u);
  assert.match(html, /data-testid="generic-game-close-view"[^>]*disabled=""/u);
});

void test("GenericGameSurfaceCard reflects degraded and disabled embedding status distinctly", () => {
  const ready = renderToStaticMarkup(
    <GenericGameSurfaceCard
      integrationId="demo-sim"
      displayName="Demo Sandbox"
      status="connected"
      actionAuthority="available"
      capabilities={["observe"]}
      latestOutcome="Ready"
      embeddingStatus="ready"
      copy={SURFACE_LABELS}
    />,
  );
  assert.ok(!ready.includes('data-testid="generic-game-embedding-notice"'));

  const degraded = renderToStaticMarkup(
    <GenericGameSurfaceCard
      integrationId="demo-sim"
      displayName="Demo Sandbox"
      status="connected"
      actionAuthority="available"
      capabilities={["observe"]}
      latestOutcome="Ready"
      embeddingStatus="degraded"
      copy={SURFACE_LABELS}
    />,
  );
  assert.ok(degraded.includes(SURFACE_LABELS.embeddingDegradedNote));

  const disabled = renderToStaticMarkup(
    <GenericGameSurfaceCard
      integrationId="demo-sim"
      displayName="Demo Sandbox"
      status="connected"
      actionAuthority="available"
      capabilities={["observe"]}
      latestOutcome="Ready"
      embeddingStatus="disabled"
      copy={SURFACE_LABELS}
    />,
  );
  assert.ok(disabled.includes(SURFACE_LABELS.embeddingDisabledNote));
});

void test("ShellStatusNotice renders all five Wave 2a states with proper ARIA roles and actions", () => {
  const kinds: readonly ShellStatusNoticeKind[] = [
    "bootstrap_failed_409",
    "session_renewal_failed",
    "host_restarting",
    "attached_external_host",
    "setup_required",
  ];
  for (const kind of kinds) {
    const html = renderToStaticMarkup(
      <ShellStatusNotice
        kind={kind}
        copy={NOTICE_LABELS}
        cause={kind === "bootstrap_failed_409" ? "conflict_existing_lock" : undefined}
        requestId={kind === "bootstrap_failed_409" ? "req-409-abc" : undefined}
        onRetry={noop}
        onCopyDiagnostic={noop}
        onOpenLogs={noop}
        onOpenSettings={noop}
        onCloseView={noop}
      />,
    );
    assert.match(html, new RegExp(`data-notice-kind="${kind}"`, "u"));
    assert.ok(html.includes(NOTICE_LABELS.notices[kind].title));
    assert.ok(html.includes('aria-labelledby="'), "notice section must reference title via aria-labelledby");
    assert.ok(!html.includes('aria-live="assertive"'), "role=alert must not duplicate aria-live=assertive");
    if (kind === "bootstrap_failed_409" || kind === "session_renewal_failed") {
      assert.match(html, /<div class="ssn-header-copy" role="alert">/u);
      assert.ok(
        !html.includes(
          '<section class="ssn-card" data-testid="shell-status-notice" data-notice-kind="' +
            kind +
            '" data-tone="danger" role="alert"',
        ),
      );
      assert.ok(html.includes('data-testid="shell-status-notice-retry"'));
      assert.ok(html.includes('data-testid="shell-status-notice-copy"'));
      assert.ok(html.includes('data-testid="shell-status-notice-copy-status"'));
    } else {
      assert.match(html, /<div class="ssn-header-copy" role="status">/u);
    }
    assert.ok(!html.includes("primary gs-action primary"));
    if (kind === "bootstrap_failed_409") {
      assert.ok(html.includes("conflict_existing_lock"));
      assert.ok(html.includes("req-409-abc"));
    }
    if (kind === "host_restarting") {
      assert.ok(html.includes('data-testid="shell-status-notice-progress"'));
      assert.ok(html.includes('role="progressbar"'));
    }
    if (kind === "attached_external_host") {
      assert.ok(html.includes('data-testid="shell-status-notice-close-view"'));
    }
    if (kind === "setup_required") {
      assert.ok(html.includes('data-testid="shell-status-notice-settings"'));
    }
    assert.ok(html.includes('data-testid="shell-status-notice-logs"'));
    assert.doesNotMatch(html, FORBIDDEN_GAME_TERMS);
  }
});

void test("ShellStatusNotice toggles copy button label when copied is true", () => {
  const html = renderToStaticMarkup(
    <ShellStatusNotice
      kind="bootstrap_failed_409"
      copy={NOTICE_LABELS}
      cause="lock_held"
      copied={true}
      onCopyDiagnostic={noop}
    />,
  );
  assert.ok(html.includes(NOTICE_LABELS.diagnosticCopied));
  assert.match(html, /data-testid="shell-status-notice-copy-status"[^>]*>Copied<\/span>/u);
});

void test("new component and CSS sources contain zero game-specific leakage, bare details, or raw color literals", () => {
  const cardSource = readFileSync(join(HERE, "GenericGameSurfaceCard.tsx"), "utf8");
  const noticeSource = readFileSync(join(HERE, "ShellStatusNotice.tsx"), "utf8");
  const cssFiles = ["generic-game-surface.css", "generic-game-surface-details.css", "shell-status-notice.css"] as const;

  for (const [name, source] of [
    ["GenericGameSurfaceCard.tsx", cardSource],
    ["ShellStatusNotice.tsx", noticeSource],
  ] as const) {
    assert.doesNotMatch(source, FORBIDDEN_GAME_TERMS, `${name} leaked game-specific term`);
  }

  assert.doesNotMatch(cardSource, /<details(?![^>]*className=)/u, "bare <details> forbidden");

  for (const cssFile of cssFiles) {
    const cssSource = readFileSync(join(HERE, "..", cssFile), "utf8");
    assert.doesNotMatch(cssSource, FORBIDDEN_GAME_TERMS, `${cssFile} leaked game-specific term`);
    assert.doesNotMatch(cssSource, /#[0-9a-fA-F]{3,8}\b/u, `hex color literal forbidden in ${cssFile}`);
    assert.doesNotMatch(cssSource, /\brgba?\(/u, `rgb/rgba color literal forbidden in ${cssFile}`);
    assert.match(cssSource, /@media\s*\(prefers-reduced-motion:\s*reduce\)/u, `${cssFile} must guard motion`);
    assert.doesNotMatch(cssSource, /@media\s*\(max-width:\s*480px\)/u, `${cssFile} should use container queries`);
    assert.match(cssSource, /@container\s*\(max-width:\s*460px\)/u, `${cssFile} must use 460px container query`);
  }
});
