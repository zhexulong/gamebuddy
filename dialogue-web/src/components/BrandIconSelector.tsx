import { type KeyboardEvent as ReactKeyboardEvent, type ReactElement, useEffect, useState } from "react";
import { problemTextWithCode } from "../composed-problem-view";
import type { Messages } from "../i18n";
import type { BrandIconVariant } from "../brand-icon-variants.generated.js";
import { readBrandIconPreference, updateBrandIconPreference } from "../brand-icon-preference-api";
import { BRAND_ICON_VARIANTS, brandIconRender, type BrandIconForeground } from "./brand-icon";
import type { SessionRotationCoordinator } from "./session-rotation-coordinator";

export type BrandIconSelectorProps = Readonly<{
  value: BrandIconVariant;
  onSelect: (variant: BrandIconVariant) => void;
  labels: Messages;
  pending?: boolean;
  error?: string | null;
  /** True monochrome rendering: accent == bracket foreground. */
  monochrome?: boolean;
  foreground?: BrandIconForeground;
}>;

function brandIconOptionLabel(variant: BrandIconVariant, labels: Messages): string {
  if (variant === "core") return labels.brandIconCore;
  if (variant === "dots") return labels.brandIconDots;
  return labels.brandIconBars;
}

function nextBrandIconVariant(current: BrandIconVariant, key: string): BrandIconVariant | null {
  const index = BRAND_ICON_VARIANTS.indexOf(current);
  if (key === "ArrowRight" || key === "ArrowDown")
    return BRAND_ICON_VARIANTS[(index + 1) % BRAND_ICON_VARIANTS.length]!;
  if (key === "ArrowLeft" || key === "ArrowUp")
    return BRAND_ICON_VARIANTS[(index - 1 + BRAND_ICON_VARIANTS.length) % BRAND_ICON_VARIANTS.length]!;
  if (key === "Home") return BRAND_ICON_VARIANTS[0]!;
  if (key === "End") return BRAND_ICON_VARIANTS[BRAND_ICON_VARIANTS.length - 1]!;
  return null;
}

export function BrandIconSelector({
  value,
  onSelect,
  labels,
  pending,
  error,
  monochrome,
  foreground,
}: BrandIconSelectorProps): ReactElement {
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, variant: BrandIconVariant): void => {
    const next = nextBrandIconVariant(variant, event.key);
    if (next === null) return;
    event.preventDefault();
    onSelect(next);
    const group = event.currentTarget.parentElement;
    group?.querySelector<HTMLButtonElement>(`[data-brand-icon-option="${next}"]`)?.focus();
  };
  return (
    <>
      <div
        className="brand-icon-selector"
        role="radiogroup"
        aria-label={labels.brandIconTitle}
        data-brand-icon-selector
        data-brand-icon-value={value}
      >
        {BRAND_ICON_VARIANTS.map((variant) => {
          const selected = variant === value;
          const render = brandIconRender(variant, { monochrome, foreground });
          return (
            <button
              key={variant}
              type="button"
              role="radio"
              aria-checked={selected}
              className="small-button brand-icon-option"
              data-brand-icon-option={variant}
              data-brand-icon-selected={selected ? "true" : "false"}
              tabIndex={selected ? 0 : -1}
              disabled={pending}
              onClick={() => onSelect(variant)}
              onKeyDown={(event) => handleKeyDown(event, variant)}
            >
              <svg className="brand-icon-preview" viewBox={render.viewBox} width="48" height="48" aria-hidden="true">
                <path d={render.bracketsPath} fill={render.bracketsFill} />
                {render.shapes.map((shape, index) => (
                  <path key={`${variant}-${String(index)}`} d={shape.path} fill={shape.fill} />
                ))}
              </svg>
              <span>{brandIconOptionLabel(variant, labels)}</span>
            </button>
          );
        })}
      </div>
      {error !== null && error !== undefined && error.length > 0 && (
        <p role="alert" className="error-banner" data-brand-icon-error>
          {error}
        </p>
      )}
    </>
  );
}

type BrandIconPreferenceView =
  | Readonly<{ kind: "loading" }>
  | Readonly<{ kind: "unavailable" }>
  | Readonly<{ kind: "error" }>
  | Readonly<{
      kind: "ready";
      revision: number;
      variant: BrandIconVariant;
      draft: BrandIconVariant | null;
      pending: boolean;
      error: string | null;
    }>;

/**
 * The Settings surface's brand-icon preference section. It reads and writes the
 * one Host-owned player preference record through its own route pair and keeps
 * the player's chosen variant and failure sentence in place when a save fails.
 */
export function BrandIconPreferenceSection({
  csrfToken,
  labels,
  sessionCoordinator,
}: Readonly<{
  csrfToken: string;
  labels: Messages;
  sessionCoordinator?: SessionRotationCoordinator;
}>): ReactElement {
  const [view, setView] = useState<BrandIconPreferenceView>({ kind: "loading" });

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const record = await (sessionCoordinator
          ? sessionCoordinator.execute(() => readBrandIconPreference(), { safeToRetry: true })
          : readBrandIconPreference());
        if (!active) return;
        setView({
          kind: "ready",
          revision: record.revision,
          variant: record.brandIconVariant,
          draft: null,
          pending: false,
          error: null,
        });
      } catch {
        if (active) setView({ kind: "unavailable" });
      }
    })();
    return () => {
      active = false;
    };
  }, [sessionCoordinator]);

  const mutate = (variant: BrandIconVariant): void => {
    if (view.kind !== "ready" || view.pending) return;
    if ((view.draft ?? view.variant) === variant) return;
    const previous = view;
    setView({ ...view, pending: true, draft: variant, error: null });
    void (async () => {
      try {
        const written = await (sessionCoordinator
          ? sessionCoordinator.execute(
              (context) =>
                updateBrandIconPreference(
                  { expectedRevision: previous.revision, brandIconVariant: variant },
                  context.tokens.platformCsrfToken,
                ),
              { csrfScope: "platform", csrfToken, safeToRetry: true },
            )
          : updateBrandIconPreference({ expectedRevision: previous.revision, brandIconVariant: variant }, csrfToken));
        setView({
          kind: "ready",
          revision: written.revision,
          variant: written.brandIconVariant,
          draft: null,
          pending: false,
          error: null,
        });
      } catch (error) {
        let revision = previous.revision;
        let confirmed = previous.variant;
        try {
          const record = await readBrandIconPreference();
          revision = record.revision;
          confirmed = record.brandIconVariant;
        } catch {
          // The failure sentence below remains the authority on why the save was refused.
        }
        setView({
          kind: "ready",
          revision,
          variant: confirmed,
          draft: variant,
          pending: false,
          error: problemTextWithCode(labels.failure, error, labels),
        });
      }
    })();
  };

  return (
    <section className="management-settings-section" aria-label={labels.brandIconTitle} data-brand-icon-settings>
      <h2>{labels.brandIconTitle}</h2>
      {view.kind === "loading" && <p className="management-settings-hint">{labels.loading}</p>}
      {view.kind === "unavailable" && <p className="management-settings-hint">{labels.failure}</p>}
      {view.kind === "error" && <p className="management-settings-hint">{labels.failure}</p>}
      {view.kind === "ready" && (
        <div className="voice-device-selector">
          <BrandIconSelector
            value={view.draft ?? view.variant}
            onSelect={mutate}
            labels={labels}
            pending={view.pending}
            error={view.error}
          />
        </div>
      )}
    </section>
  );
}
