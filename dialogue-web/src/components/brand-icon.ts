import { BRAND_ICON_VARIANTS, type BrandIconVariant } from "../brand-icon-variants.generated.js";

export { BRAND_ICON_VARIANTS, type BrandIconVariant };

/** The product brand mark's viewBox; the soft brackets and every variant geometry share it. */
export const BRAND_ICON_VIEWBOX = "0 0 100 100";

export const BRAND_ICON_COLORS = Object.freeze({
  ink: "#1b1c21",
  ivory: "#f7f5f0",
  amber: "#e07a3d",
} as const);

export type BrandIconForeground = "ink" | "ivory";

export const SOFT_BRACKETS_UPPER_LEFT_PATH =
  "M 10,36 C 10,16 16,10 36,10 L 49,10 C 51.8,10 53,11.2 53,14 L 53,20.5 C 53,23.3 51.8,24.5 49,24.5 L 33,24.5 C 26.8,24.5 24.5,26.8 24.5,33 L 24.5,49 C 24.5,51.8 23.3,53 20.5,53 L 14,53 C 11.2,53 10,51.8 10,49 Z";

export const SOFT_BRACKETS_LOWER_RIGHT_PATH =
  "M 90,64 C 90,84 84,90 64,90 L 51,90 C 48.2,90 47,88.8 47,86 L 47,79.5 C 47,76.7 48.2,75.5 51,75.5 L 67,75.5 C 73.2,75.5 75.5,73.2 75.5,67 L 75.5,51 C 75.5,48.2 76.7,47 79.5,47 L 86,47 C 88.8,47 90,48.2 90,51 Z";

/** The one soft-brackets path every variant draws unchanged. */
export const SOFT_BRACKETS_PATH = `${SOFT_BRACKETS_UPPER_LEFT_PATH} ${SOFT_BRACKETS_LOWER_RIGHT_PATH}`;

export type BrandIconSquircleShape = Readonly<{ kind: "squircle"; cx: number; cy: number; half: number }>;
export type BrandIconBarShape = Readonly<{
  kind: "bar";
  x: number;
  y: number;
  width: number;
  height: number;
}>;
export type BrandIconShape = BrandIconSquircleShape | BrandIconBarShape;

/**
 * The pure geometry authority for the three brand icon variants. D-0 is the
 * off-center core squircle; D-2 is the three pulse dots; D-3 is the three
 * vertical thinking bars. Arrays are frozen and derived from the single
 * `BRAND_ICON_VARIANTS` vocabulary.
 */
export const BRAND_ICON_GEOMETRY: Readonly<Record<BrandIconVariant, readonly BrandIconShape[]>> = Object.freeze({
  core: Object.freeze([Object.freeze({ kind: "squircle", cx: 52, cy: 48, half: 10.5 })]),
  dots: Object.freeze([
    Object.freeze({ kind: "squircle", cx: 34, cy: 50, half: 5.5 }),
    Object.freeze({ kind: "squircle", cx: 50, cy: 50, half: 5.5 }),
    Object.freeze({ kind: "squircle", cx: 66, cy: 50, half: 5.5 }),
  ]),
  bars: Object.freeze([
    Object.freeze({ kind: "bar", x: 35.5, y: 34, width: 8, height: 32 }),
    Object.freeze({ kind: "bar", x: 46.4, y: 34, width: 8, height: 32 }),
    Object.freeze({ kind: "bar", x: 57.3, y: 34, width: 8, height: 32 }),
  ]),
});

function rounded(value: number): string {
  const scaled = Math.round(value * 100) / 100;
  return Object.is(scaled, -0) ? "0" : String(scaled);
}

function superellipsePoint(cx: number, cy: number, rx: number, ry: number, angle: number): [number, number] {
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  const x = cx + rx * Math.sign(cosine) * Math.sqrt(Math.abs(cosine));
  const y = cy + ry * Math.sign(sine) * Math.sqrt(Math.abs(sine));
  return [x, y];
}

/**
 * A closed continuous-curvature squircle path: 16 sampled superellipse points
 * converted to cubic Beziers with Catmull-Rom tangents, so every join shares
 * one tangent direction and the shape is the same on every render/measurement.
 */
export function squirclePath(cx: number, cy: number, rx: number, ry: number): string {
  const samples = 16;
  const points = Array.from({ length: samples }, (_, index) =>
    superellipsePoint(cx, cy, rx, ry, (index / samples) * Math.PI * 2),
  );
  const at = (index: number): [number, number] => points[((index % samples) + samples) % samples]!;
  let path = `M ${rounded(at(0)[0])},${rounded(at(0)[1])}`;
  for (let index = 0; index < samples; index += 1) {
    const previous = at(index - 1);
    const current = at(index);
    const next = at(index + 1);
    const after = at(index + 2);
    const control1: [number, number] = [
      current[0] + (next[0] - previous[0]) / 6,
      current[1] + (next[1] - previous[1]) / 6,
    ];
    const control2: [number, number] = [next[0] - (after[0] - current[0]) / 6, next[1] - (after[1] - current[1]) / 6];
    path += ` C ${rounded(control1[0])},${rounded(control1[1])} ${rounded(control2[0])},${rounded(control2[1])} ${rounded(next[0])},${rounded(next[1])}`;
  }
  return `${path} Z`;
}

export function brandIconShapePath(shape: BrandIconShape): string {
  if (shape.kind === "squircle") return squirclePath(shape.cx, shape.cy, shape.half, shape.half);
  const cx = shape.x + shape.width / 2;
  const cy = shape.y + shape.height / 2;
  return squirclePath(cx, cy, shape.width / 2, shape.height / 2);
}

export type BrandIconPaint = Readonly<{ brackets: string; accent: string; monochrome: boolean }>;

/**
 * The two-colour brand palette and its true monochrome option: when monochrome
 * is requested, the accent is the bracket foreground itself (one ink only).
 */
export function brandIconPaint(
  options: Readonly<{ monochrome?: boolean; foreground?: BrandIconForeground }> = {},
): BrandIconPaint {
  const brackets = options.foreground === "ivory" ? BRAND_ICON_COLORS.ivory : BRAND_ICON_COLORS.ink;
  const monochrome = options.monochrome === true;
  return Object.freeze({
    brackets,
    accent: monochrome ? brackets : BRAND_ICON_COLORS.amber,
    monochrome,
  });
}

export type BrandIconShapeRender = Readonly<{ path: string; fill: string }>;

export type BrandIconRenderModel = Readonly<{
  viewBox: string;
  bracketsPath: string;
  bracketsFill: string;
  accentFill: string;
  monochrome: boolean;
  shapes: readonly BrandIconShapeRender[];
}>;

/** The complete pure render model for one variant; every variant shares `SOFT_BRACKETS_PATH`. */
export function brandIconRender(
  variant: BrandIconVariant,
  options: Readonly<{ monochrome?: boolean; foreground?: BrandIconForeground }> = {},
): BrandIconRenderModel {
  const paint = brandIconPaint(options);
  const shapes = BRAND_ICON_GEOMETRY[variant].map((shape) =>
    Object.freeze({ path: brandIconShapePath(shape), fill: paint.accent }),
  );
  return Object.freeze({
    viewBox: BRAND_ICON_VIEWBOX,
    bracketsPath: SOFT_BRACKETS_PATH,
    bracketsFill: paint.brackets,
    accentFill: paint.accent,
    monochrome: paint.monochrome,
    shapes: Object.freeze(shapes),
  });
}
