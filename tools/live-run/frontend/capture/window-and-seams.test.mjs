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

test("setWindowSize resizes Tauri outer HWND on win32 instead of calling CDP Browser.setWindowBounds", async () => {
  const { mkdtempSync, rmSync, writeFileSync } = require("node:fs");
  const { tmpdir } = require("node:os");
  const dir = mkdtempSync(join(tmpdir(), "gb-win-resize-"));
  const statePath = join(dir, "launch.json");
  writeFileSync(statePath, JSON.stringify({ shell: "tauri", browserPid: 4242 }));
  try {
    const resized = [];
    let cdpCalled = false;
    let viewport = { innerWidth: 960, innerHeight: 640, outerWidth: 975, outerHeight: 677, devicePixelRatio: 1.5 };
    const { setWindowSize } = createWindowAndSeamHelpers({
      repoRoot: REPO_ROOT,
      recordFact: () => {},
      launchStatePath: statePath,
      platform: "win32",
      resizeHwnd(pid, wPx, hPx) {
        resized.push({ pid, wPx, hPx });
        viewport = { ...viewport, innerWidth: Math.round(wPx / 1.5), innerHeight: Math.round(hPx / 1.5) };
      },
    });
    const page = {
      context() {
        return {
          async newCDPSession() {
            cdpCalled = true;
            throw new Error("must not call CDP Browser.setWindowBounds for Tauri WebView2");
          },
        };
      },
      async evaluate() {
        return viewport;
      },
      async waitForTimeout() {},
    };
    const result = await setWindowSize(page, 1440, 900);
    assert.equal(cdpCalled, false);
    assert.deepEqual(resized, [{ pid: 4242, wPx: 2160, hPx: 1350 }]);
    assert.equal(result.innerWidth, 1440);
    assert.equal(result.innerHeight, 900);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
