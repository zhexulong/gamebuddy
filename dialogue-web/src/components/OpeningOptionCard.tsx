import { type ReactElement, useEffect, useRef, useState } from "react";
import type { Messages } from "../i18n";
import { MarkdownMessage } from "./MarkdownMessage";

export type OpeningOption = Readonly<{ label: string | null; text: string; optionId: string }>;

function openingPreview(text: string): Readonly<{ action: string | null; spoken: string }> {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const isBeat = (line: string): boolean => {
    const normalized = line.replace(/＊/gu, "*");
    return normalized.length > 2 && normalized.startsWith("*") && normalized.endsWith("*");
  };
  const first = lines[0] ?? "";
  if (!isBeat(first)) return { action: null, spoken: first };
  return { action: first, spoken: lines.find((line) => !isBeat(line)) ?? first };
}

function openingHasExtraText(text: string, preview: Readonly<{ action: string | null; spoken: string }>): boolean {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const shownCount = preview.action !== null && lines.length > 1 ? 2 : 1;
  return lines.length > shownCount;
}

export function OpeningOptionCard({
  variant,
  name,
  expanded,
  labels,
  onUse,
  onToggleExpand,
}: Readonly<{
  variant: OpeningOption;
  name: string;
  expanded: boolean;
  labels: Messages;
  onUse: () => void;
  onToggleExpand: () => void;
}>): ReactElement {
  const preview = openingPreview(variant.text);
  const hasExtraText = openingHasExtraText(variant.text, preview);
  const readingRef = useRef<HTMLDivElement>(null);
  const [truncated, setTruncated] = useState(false);

  useEffect(() => {
    if (hasExtraText) {
      setTruncated(false);
      return;
    }
    const container = readingRef.current;
    if (container === null) return;
    const measure = (): void => {
      const clamped = container.querySelectorAll<HTMLElement>(".opening-option-action, .opening-option-line");
      const overflows = [...clamped].some((el) => el.scrollHeight > el.clientHeight + 1);
      setTruncated((prev) => (prev === overflows ? prev : overflows));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, [hasExtraText, variant.text]);

  const canExpand = hasExtraText || truncated || expanded;
  const revealName = (expanded ? labels.openingCollapseName : labels.openingExpandName).replace("{{name}}", name);

  return (
    <div role="listitem">
      <div className="opening-option-card" data-testid="opening-option-card">
        <div className="opening-option" data-testid="opening-option" ref={readingRef}>
          <span className="opening-option-name" data-testid="opening-option-name">
            {name}
          </span>
          {preview.action !== null && <MarkdownMessage className="opening-option-action" text={preview.action} />}
          <MarkdownMessage className="opening-option-line" testId="opening-option-line" text={preview.spoken} />
        </div>
        {expanded && (
          <div className="opening-option-full" id={`${variant.optionId}-full`} data-testid="opening-option-full">
            <MarkdownMessage text={variant.text} />
          </div>
        )}
        <div className="opening-option-footer">
          <button
            type="button"
            className="opening-option-commit small-button primary"
            data-testid="opening-option-commit"
            onClick={onUse}
          >
            {labels.openingUse}
          </button>
          {canExpand && (
            <button
              type="button"
              className="opening-option-expand small-button"
              data-testid="opening-option-expand"
              aria-expanded={expanded}
              {...(expanded ? { "aria-controls": `${variant.optionId}-full` } : {})}
              aria-label={revealName}
              title={revealName}
              onClick={onToggleExpand}
            >
              {expanded ? labels.openingCollapse : labels.openingExpand}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
