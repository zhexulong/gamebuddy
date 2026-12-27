import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const { createWindowAndSeamHelpers } = require("./window-and-seams.cjs");
const { join } = await import("node:path");

const REPO_ROOT = join(import.meta.dirname, "..", "..", "..", "..");

function makeHelpers(lines) {
  return createWindowAndSeamHelpers({ repoRoot: REPO_ROOT, recordFact: (line) => lines.push(line) });
}

test("auditVisualSeams flags zero-bordered-population instead of silently passing", async () => {
  const lines = [];
  const { auditVisualSeams } = makeHelpers(lines);
  const page = {
    async evaluate() {
      return {
        activeScopes: ['section[data-testid="chat-surface"]'],
        menus: [],
        underfilledMenus: [],
        drawerScopesExamined: 0,
        contradictoryStatus: [],
        bordered: { elements: 0, maxDepth: 0, nestedAtOrAbove3: 0, deepestChains: [] },
        loading: { loadingText: [], bareLoadingText: [] },
      };
    },
  };
  await auditVisualSeams(page, "test.png");
  assert.ok(
    lines.some((line) => line.includes("WARN zero-bordered-population")),
    lines.join("\n"),
  );
});

test("auditVisualSeams border predicate counts 150%/125% HiDPI subpixel borders and rejects slash-alpha zero", () => {
  const src = require("node:fs").readFileSync(join(import.meta.dirname, "window-and-seams.cjs"), "utf8");
  const nonTransMatch = src.match(/const nonTransparent = [\s\S]*?\n    \};/u);
  const hasBorderMatch = src.match(/const hasVisibleBorder = [\s\S]*?\n    \};/u);
  assert.ok(nonTransMatch && hasBorderMatch, "expected border helpers in window-and-seams.cjs");
  const evalFn = new Function(
    `${nonTransMatch[0]}\n${hasBorderMatch[0]}\nreturn { nonTransparent, hasVisibleBorder };`,
  );
  const { nonTransparent, hasVisibleBorder } = evalFn();

  assert.equal(nonTransparent("rgba(0, 0, 0, 0)"), false);
  assert.equal(nonTransparent("rgba(0, 0, 0, 0.12)"), true);
  assert.equal(nonTransparent("rgb(0 0 0 / 0)"), false);
  assert.equal(nonTransparent("rgb(0 0 0 / 0.2)"), true);
  assert.equal(nonTransparent("color(srgb 0 0 0 / 0)"), false);
  assert.equal(nonTransparent("color(srgb 0 0 0 / 0.15)"), true);

  const side = (w, s, c) => ({
    borderTopWidth: w,
    borderTopStyle: s,
    borderTopColor: c,
    borderRightWidth: "0px",
    borderRightStyle: "none",
    borderRightColor: "transparent",
    borderBottomWidth: "0px",
    borderBottomStyle: "none",
    borderBottomColor: "transparent",
    borderLeftWidth: "0px",
    borderLeftStyle: "none",
    borderLeftColor: "transparent",
  });
  assert.equal(hasVisibleBorder(side("0.666667px", "solid", "rgb(180, 170, 165)")), true, "150% DPI 1px border");
  assert.equal(hasVisibleBorder(side("0.8px", "solid", "rgb(180, 170, 165)")), true, "125% DPI 1px border");
  assert.equal(
    hasVisibleBorder(side("0.666667px", "solid", "color(srgb 0 0 0 / 0)")),
    false,
    "transparent slash-alpha",
  );
  assert.equal(hasVisibleBorder(side("0px", "solid", "rgb(180, 170, 165)")), false, "zero width");
});
