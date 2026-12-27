import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { messages } from "../i18n";
import {
  BRAND_ICON_COLORS,
  BRAND_ICON_GEOMETRY,
  BRAND_ICON_VARIANTS,
  BRAND_ICON_VIEWBOX,
  SOFT_BRACKETS_LOWER_RIGHT_PATH,
  SOFT_BRACKETS_PATH,
  SOFT_BRACKETS_UPPER_LEFT_PATH,
  brandIconRender,
  type BrandIconVariant,
} from "./brand-icon";
import { BrandIconSelector } from "./BrandIconSelector";

const LABELS = messages("en");

type ReactElementLike = Readonly<{
  type?: unknown;
  props?: Readonly<Record<string, unknown>>;
}>;

function findOptionElement(node: unknown, variant: BrandIconVariant): ReactElementLike | null {
  if (node === null || node === undefined) return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findOptionElement(child, variant);
      if (found !== null) return found;
    }
    return null;
  }
  if (typeof node !== "object") return null;
  const element = node as ReactElementLike;
  if (element.props?.["data-brand-icon-option"] === variant) return element;
  return findOptionElement(element.props?.children, variant);
}

void test("brand icon variants share the exact softBrackets path and their declared geometry", () => {
  assert.deepEqual(BRAND_ICON_VARIANTS, ["core", "dots", "bars"]);
  assert.equal(SOFT_BRACKETS_PATH, `${SOFT_BRACKETS_UPPER_LEFT_PATH} ${SOFT_BRACKETS_LOWER_RIGHT_PATH}`);
  assert.ok(SOFT_BRACKETS_PATH.startsWith("M 10,36 C 10,16 16,10 36,10"));
  assert.ok(SOFT_BRACKETS_PATH.includes("M 90,64 C 90,84 84,90 64,90"));
  assert.deepEqual(BRAND_ICON_GEOMETRY.core, [{ kind: "squircle", cx: 52, cy: 48, half: 10.5 }]);
  assert.deepEqual(
    BRAND_ICON_GEOMETRY.dots.map((shape) => ("cx" in shape ? shape.cx : null)),
    [34, 50, 66],
  );
  assert.deepEqual(
    BRAND_ICON_GEOMETRY.bars.map((shape) => ("x" in shape ? shape.x : null)),
    [35.5, 46.4, 57.3],
  );

  for (const variant of BRAND_ICON_VARIANTS) {
    const model = brandIconRender(variant);
    assert.equal(model.viewBox, BRAND_ICON_VIEWBOX);
    assert.equal(model.bracketsPath, SOFT_BRACKETS_PATH);
    assert.equal(model.shapes.length, variant === "core" ? 1 : 3);
    const html = renderToStaticMarkup(<BrandIconSelector value={variant} onSelect={() => {}} labels={LABELS} />);
    assert.equal(html.split(SOFT_BRACKETS_PATH).length - 1, 3, `${variant} renders all three option previews`);
  }
});

void test("brand icon paint keeps amber separate and has a true monochrome option where accent equals brackets", () => {
  const amber = brandIconRender("core", { foreground: "ink" });
  assert.equal(amber.bracketsFill, BRAND_ICON_COLORS.ink);
  assert.equal(amber.accentFill, BRAND_ICON_COLORS.amber);
  assert.equal(amber.monochrome, false);
  assert.notEqual(amber.accentFill, amber.bracketsFill);
  assert.equal(amber.shapes[0]?.fill, BRAND_ICON_COLORS.amber);

  const monochromeIvory = brandIconRender("dots", { monochrome: true, foreground: "ivory" });
  assert.equal(monochromeIvory.monochrome, true);
  assert.equal(monochromeIvory.bracketsFill, BRAND_ICON_COLORS.ivory);
  assert.equal(monochromeIvory.accentFill, monochromeIvory.bracketsFill);
  assert.ok(monochromeIvory.shapes.every((shape) => shape.fill === monochromeIvory.bracketsFill));
  assert.notEqual(monochromeIvory.accentFill, BRAND_ICON_COLORS.amber);

  const html = renderToStaticMarkup(
    <BrandIconSelector value="dots" onSelect={() => {}} labels={LABELS} monochrome foreground="ivory" />,
  );
  assert.equal(html.includes(BRAND_ICON_COLORS.amber), false);
  assert.equal(html.includes(BRAND_ICON_COLORS.ink), false);
  assert.ok(html.includes(BRAND_ICON_COLORS.ivory));
});

void test("brand icon selector dispatches selection on press and keyboard navigation", () => {
  const calls: BrandIconVariant[] = [];
  const tree = BrandIconSelector({
    value: "core",
    onSelect: (variant) => calls.push(variant),
    labels: LABELS,
  });
  const dots = findOptionElement(tree, "dots");
  assert.ok(dots !== null);
  (dots.props?.onClick as () => void)();
  assert.deepEqual(calls, ["dots"]);

  const bars = findOptionElement(tree, "bars");
  assert.ok(bars !== null);
  (bars.props?.onClick as () => void)();
  assert.deepEqual(calls, ["dots", "bars"]);

  const core = findOptionElement(tree, "core");
  assert.ok(core !== null);
  let prevented = false;
  (core.props?.onKeyDown as (event: Record<string, unknown>) => void)({
    key: "ArrowRight",
    preventDefault: () => {
      prevented = true;
    },
    currentTarget: { parentElement: null },
  });
  assert.equal(prevented, true);
  assert.deepEqual(calls, ["dots", "bars", "dots"]);
});

void test("brand icon selector shows the failure sentence without dropping the chosen variant", () => {
  const html = renderToStaticMarkup(
    <BrandIconSelector value="dots" onSelect={() => {}} labels={LABELS} error="Operation failed." />,
  );
  const dots = /<button[^>]*data-brand-icon-option="dots"[^>]*>/u.exec(html)?.[0] ?? "";
  assert.ok(dots.includes('aria-checked="true"'));
  const core = /<button[^>]*data-brand-icon-option="core"[^>]*>/u.exec(html)?.[0] ?? "";
  assert.ok(core.includes('aria-checked="false"'));
  assert.ok(html.includes('role="alert"'));
  assert.ok(html.includes("Operation failed."));
  assert.equal(html.includes('aria-label="Icon Style"'), true);
  assert.equal(html.includes("Core (D-0)"), true);
  assert.equal(html.includes("Pulse Dots (D-2)"), true);
  assert.equal(html.includes("Thinking Bars (D-3)"), true);
  assert.ok(messages("zh-CN").brandIconTitle.length > 0);
});
