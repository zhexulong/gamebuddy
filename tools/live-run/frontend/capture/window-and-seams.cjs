// Real OS window resize (from desktop-tauri/tauri.conf.json) and runtime DOM visual-seam audit.
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { existsSync, readFileSync } = require("node:fs");

const WINDOW_SIZE_WARN_TOLERANCE_PX = 8;
const WINDOW_SIZE_HARD_TOLERANCE_PX = 120;
const SHOT_SIZE_WARN_TOLERANCE_PX = 16;
const SHOT_SIZE_HARD_TOLERANCE_PX = 120;

function readLaunchTarget(launchStatePath) {
  if (typeof launchStatePath !== "string" || launchStatePath.length === 0 || !existsSync(launchStatePath)) {
    return null;
  }
  try {
    const parsed = JSON.parse(readFileSync(launchStatePath, "utf8"));
    const shell = typeof parsed?.shell === "string" ? parsed.shell : null;
    const browserPid = Number.isInteger(parsed?.browserPid) && parsed.browserPid > 0 ? parsed.browserPid : null;
    return Object.freeze({ shell, browserPid });
  } catch {
    return null;
  }
}

function resizeTopLevelHwndForPid(pid, targetWidthPx, targetHeightPx) {
  const script = [
    "Add-Type @'",
    "using System;",
    "using System.Runtime.InteropServices;",
    "public static class GbWinResize {",
    '  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }',
    '  [DllImport("user32.dll")] public static extern IntPtr SetProcessDpiAwarenessContext(IntPtr v);',
    '  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);',
    '  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out RECT r);',
    '  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);',
    '  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);',
    '  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);',
    "}",
    "'@",
    "[GbWinResize]::SetProcessDpiAwarenessContext([IntPtr](-4)) | Out-Null",
    `$p = Get-Process -Id ${pid} -ErrorAction Stop`,
    "$h = $p.MainWindowHandle",
    "if ($h -eq [IntPtr]::Zero) { throw 'main_window_handle_missing' }",
    "if ([GbWinResize]::IsIconic($h)) { [GbWinResize]::ShowWindow($h, 9) | Out-Null }",
    "$wr = New-Object GbWinResize+RECT; [GbWinResize]::GetWindowRect($h, [ref]$wr) | Out-Null",
    "$cr = New-Object GbWinResize+RECT; [GbWinResize]::GetClientRect($h, [ref]$cr) | Out-Null",
    "$frameW = ($wr.R - $wr.L) - ($cr.R - $cr.L)",
    "$frameH = ($wr.B - $wr.T) - ($cr.B - $cr.T)",
    `$outerW = [int]${targetWidthPx} + $frameW`,
    `$outerH = [int]${targetHeightPx} + $frameH`,
    "if (-not [GbWinResize]::SetWindowPos($h, [IntPtr]::Zero, 0, 0, $outerW, $outerH, 0x0016)) { throw 'set_window_pos_failed' }",
  ].join("\n");
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    windowsHide: true,
    timeout: 10_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function readWindowConfig(tauriConfigPath) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(tauriConfigPath, "utf8"));
  } catch (error) {
    throw new Error(`window_config_unreadable:${tauriConfigPath}:${String(error).split("\n")[0].slice(0, 200)}`);
  }
  const windows = Array.isArray(parsed?.app?.windows) ? parsed.app.windows : [];
  const main = windows.find((entry) => entry?.label === "main") ?? windows[0] ?? null;
  if (main === null) throw new Error(`window_config_missing_main_window:${tauriConfigPath}`);
  const field = (name) => {
    const value = main[name];
    if (!Number.isInteger(value) || value <= 0)
      throw new Error(`window_config_invalid:${tauriConfigPath}:app.windows[0].${name}=${JSON.stringify(value)}`);
    return value;
  };
  return Object.freeze({
    path: tauriConfigPath,
    defaultWidth: field("width"),
    defaultHeight: field("height"),
    minWidth: field("minWidth"),
    minHeight: field("minHeight"),
  });
}

function buildWindowTiers(config) {
  return Object.freeze({
    min: Object.freeze({
      width: config.minWidth,
      height: config.minHeight,
      tag: `${config.minWidth}x${config.minHeight}`,
    }),
    default: Object.freeze({
      width: config.defaultWidth,
      height: config.defaultHeight,
      tag: `${config.defaultWidth}x${config.defaultHeight}`,
    }),
    wide: Object.freeze({ width: 1440, height: 900, tag: "1440x900" }),
  });
}

async function readViewport(page) {
  return await page.evaluate(() => ({
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    outerWidth: window.outerWidth,
    outerHeight: window.outerHeight,
    devicePixelRatio: window.devicePixelRatio,
  }));
}

async function waitForWindowSettled(page, { timeoutMs = 5000, settleMs = 150 } = {}) {
  const started = Date.now();
  let previous = await readViewport(page);
  for (;;) {
    await page.waitForTimeout(settleMs);
    const current = await readViewport(page);
    if (current.innerWidth === previous.innerWidth && current.innerHeight === previous.innerHeight) return current;
    previous = current;
    if (Date.now() - started > timeoutMs) {
      throw new Error(
        `window_resize_not_settled:inner=${previous.innerWidth}x${previous.innerHeight}:after=${timeoutMs}ms`,
      );
    }
  }
}

async function cdpWindowSend(cdp, method, params) {
  try {
    return await cdp.send(method, params);
  } catch (error) {
    throw new Error(`window_resize_failed:${method}:${String(error).split("\n")[0].slice(0, 200)}`);
  }
}

function createWindowAndSeamHelpers({
  repoRoot,
  recordFact,
  launchStatePath = process.env.GB_SHOTS_LAUNCH_STATE,
  resizeHwnd = resizeTopLevelHwndForPid,
  platform = process.platform,
}) {
  const tauriConfigPath = path.join(repoRoot, "desktop-tauri", "tauri.conf.json");
  const windowConfig = readWindowConfig(tauriConfigPath);
  const windowTiers = buildWindowTiers(windowConfig);

  async function setWindowSizeViaOuterHwnd(page, width, height, browserPid) {
    const initial = await readViewport(page);
    const dpr = Number.isFinite(initial.devicePixelRatio) && initial.devicePixelRatio > 0 ? initial.devicePixelRatio : 1;
    let targetPxW = Math.round(width * dpr);
    let targetPxH = Math.round(height * dpr);
    let reading = initial;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      resizeHwnd(browserPid, targetPxW, targetPxH);
      reading = await waitForWindowSettled(page);
      const widthOffset = width - reading.innerWidth;
      const heightOffset = height - reading.innerHeight;
      if (Math.abs(widthOffset) <= 1 && Math.abs(heightOffset) <= 1) break;
      const nextDpr = Number.isFinite(reading.devicePixelRatio) && reading.devicePixelRatio > 0 ? reading.devicePixelRatio : dpr;
      targetPxW = Math.max(1, targetPxW + Math.round(widthOffset * nextDpr));
      targetPxH = Math.max(1, targetPxH + Math.round(heightOffset * nextDpr));
    }
    return { reading, boundsWidth: targetPxW, boundsHeight: targetPxH };
  }

  async function setWindowSize(page, width, height) {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
      throw new Error(`window_size_invalid:${width}x${height}`);
    }
    if (width < windowConfig.minWidth || height < windowConfig.minHeight) {
      throw new Error(
        `window_size_below_configured_minimum:${width}x${height}:min=${windowConfig.minWidth}x${windowConfig.minHeight}:source=${windowConfig.path}`,
      );
    }
    const launchTarget = readLaunchTarget(launchStatePath);
    if (platform === "win32" && launchTarget?.shell === "tauri" && launchTarget.browserPid !== null) {
      const { reading, boundsWidth, boundsHeight } = await setWindowSizeViaOuterHwnd(
        page,
        width,
        height,
        launchTarget.browserPid,
      );
      if (reading.innerWidth < windowConfig.minWidth || reading.innerHeight < windowConfig.minHeight) {
        throw new Error(
          `window_below_configured_minimum:requested=${width}x${height}:actual=${reading.innerWidth}x${reading.innerHeight}:min=${windowConfig.minWidth}x${windowConfig.minHeight}`,
        );
      }
      const widthDelta = Math.abs(reading.innerWidth - width);
      const heightDelta = Math.abs(reading.innerHeight - height);
      if (widthDelta > WINDOW_SIZE_WARN_TOLERANCE_PX || heightDelta > WINDOW_SIZE_WARN_TOLERANCE_PX) {
        recordFact(
          `WINDOW-SIZE: clamped requested=${width}x${height} actual=${reading.innerWidth}x${reading.innerHeight} min=${windowConfig.minWidth}x${windowConfig.minHeight}`,
        );
      }
      if (widthDelta > WINDOW_SIZE_HARD_TOLERANCE_PX || heightDelta > WINDOW_SIZE_HARD_TOLERANCE_PX) {
        throw new Error(
          `window_resize_mismatch:requested=${width}x${height}:actual=${reading.innerWidth}x${reading.innerHeight}:min=${windowConfig.minWidth}x${windowConfig.minHeight}`,
        );
      }
      return {
        requestedWidth: width,
        requestedHeight: height,
        innerWidth: reading.innerWidth,
        innerHeight: reading.innerHeight,
        boundsWidth,
        boundsHeight,
      };
    }
    let cdp;
    try {
      cdp = await page.context().newCDPSession(page);
    } catch (error) {
      throw new Error(`window_resize_failed:newCDPSession:${String(error).split("\n")[0].slice(0, 200)}`);
    }
    try {
      let target = await cdpWindowSend(cdp, "Browser.getWindowForTarget", {});
      const windowId = target?.windowId;
      if (!Number.isInteger(windowId) || windowId < 0) {
        throw new Error(`window_resize_failed:Browser.getWindowForTarget:no_window_id:${JSON.stringify(target)}`);
      }
      if (target?.bounds?.windowState && target.bounds.windowState !== "normal") {
        await cdpWindowSend(cdp, "Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } });
        await page.waitForTimeout(150);
        target = await cdpWindowSend(cdp, "Browser.getWindowForTarget", {});
      }
      const initial = await readViewport(page);
      const outerWidth = Number.isFinite(target?.bounds?.width) ? target.bounds.width : initial.outerWidth;
      const outerHeight = Number.isFinite(target?.bounds?.height) ? target.bounds.height : initial.outerHeight;
      let boundsWidth = Math.round(outerWidth + (width - initial.innerWidth));
      let boundsHeight = Math.round(outerHeight + (height - initial.innerHeight));
      if (!Number.isFinite(boundsWidth) || boundsWidth <= 0 || !Number.isFinite(boundsHeight) || boundsHeight <= 0) {
        throw new Error(`window_resize_failed:Browser.setWindowBounds:invalid_bounds:${boundsWidth}x${boundsHeight}`);
      }
      let reading = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await cdpWindowSend(cdp, "Browser.setWindowBounds", {
          windowId,
          bounds: { width: boundsWidth, height: boundsHeight, windowState: "normal" },
        });
        reading = await waitForWindowSettled(page);
        const widthOffset = width - reading.innerWidth;
        const heightOffset = height - reading.innerHeight;
        if (Math.abs(widthOffset) <= 1 && Math.abs(heightOffset) <= 1) break;
        boundsWidth += Math.round(widthOffset);
        boundsHeight += Math.round(heightOffset);
        if (boundsWidth <= 0 || boundsHeight <= 0) break;
      }
      if (reading === null) reading = await readViewport(page);
      if (reading.innerWidth < windowConfig.minWidth || reading.innerHeight < windowConfig.minHeight) {
        throw new Error(
          `window_below_configured_minimum:requested=${width}x${height}:actual=${reading.innerWidth}x${reading.innerHeight}:min=${windowConfig.minWidth}x${windowConfig.minHeight}`,
        );
      }
      const widthDelta = Math.abs(reading.innerWidth - width);
      const heightDelta = Math.abs(reading.innerHeight - height);
      if (widthDelta > WINDOW_SIZE_WARN_TOLERANCE_PX || heightDelta > WINDOW_SIZE_WARN_TOLERANCE_PX) {
        recordFact(
          `WINDOW-SIZE: clamped requested=${width}x${height} actual=${reading.innerWidth}x${reading.innerHeight} min=${windowConfig.minWidth}x${windowConfig.minHeight}`,
        );
      }
      if (widthDelta > WINDOW_SIZE_HARD_TOLERANCE_PX || heightDelta > WINDOW_SIZE_HARD_TOLERANCE_PX) {
        throw new Error(
          `window_resize_mismatch:requested=${width}x${height}:actual=${reading.innerWidth}x${reading.innerHeight}:min=${windowConfig.minWidth}x${windowConfig.minHeight}`,
        );
      }
      return {
        requestedWidth: width,
        requestedHeight: height,
        innerWidth: reading.innerWidth,
        innerHeight: reading.innerHeight,
        boundsWidth,
        boundsHeight,
      };
    } finally {
      await cdp.detach().catch(() => undefined);
    }
  }

  function visualSeamFacts() {
    const isVisible = (el) => {
      if (!(el instanceof Element)) return false;
      if (typeof el.checkVisibility === "function") {
        if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const style = getComputedStyle(el);
      return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0";
    };
    const partOf = (el) => {
      if (el.id) return `#${CSS.escape(el.id)}`;
      let out = el.tagName.toLowerCase();
      const testid = el.getAttribute("data-testid");
      if (testid) out += `[data-testid="${testid.replace(/"/gu, '\\"')}"]`;
      const classes = typeof el.className === "string" ? el.className.trim().split(/\s+/u).filter(Boolean) : [];
      if (classes.length > 0) out += `.${classes.slice(0, 2).join(".")}`;
      const parent = el.parentElement;
      if (parent !== null) {
        const sameTag = [...parent.children].filter((sibling) => sibling.tagName === el.tagName);
        if (sameTag.length > 1) out += `:nth-of-type(${sameTag.indexOf(el) + 1})`;
      }
      return out;
    };
    const selectorOf = (el) => {
      if (!(el instanceof Element)) return String(el);
      const parts = [];
      let node = el;
      let steps = 0;
      while (
        node !== null &&
        node instanceof Element &&
        node !== document.body &&
        node !== document.documentElement &&
        steps < 4
      ) {
        parts.unshift(partOf(node));
        if (node.id || node.getAttribute("data-testid")) break;
        node = node.parentElement;
        steps += 1;
      }
      return parts.join(" > ") || partOf(el);
    };
    const textOf = (el) => (el.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 80);

    const menus = [
      ...new Set([...document.querySelectorAll('.message-more-menu, [data-testid="message-more-menu"]')]),
    ].filter(isVisible);
    const menuFacts = menus.map((menu) => {
      const buttons = [...menu.querySelectorAll("button, [role='button']")].filter(isVisible);
      return {
        selector: selectorOf(menu),
        buttons: buttons.length,
        actionSelectors: buttons.map(selectorOf),
        labels: buttons.map((button) =>
          (button.getAttribute("aria-label") ?? button.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 40),
        ),
      };
    });
    const underfilledMenus = menuFacts.filter((menu) => menu.buttons < 2);

    const scopeSet = new Set();
    for (const dialog of document.querySelectorAll("dialog[open]")) {
      if (isVisible(dialog)) scopeSet.add(dialog);
    }
    for (const el of document.querySelectorAll("[data-testid]")) {
      if (!isVisible(el)) continue;
      const testid = el.getAttribute("data-testid") ?? "";
      const className = typeof el.className === "string" ? el.className : "";
      const drawerLike =
        el.matches('[role="dialog"], .context-panel') ||
        /(?:^|[-_])(drawer|inspector)(?:[-_](panel|content|surface))?$/iu.test(testid) ||
        (/drawer/iu.test(className) && !/trigger/iu.test(className));
      if (drawerLike) scopeSet.add(el);
    }
    const contradictoryStatus = [];
    for (const scope of scopeSet) {
      const success = [...scope.querySelectorAll(".success-banner")].filter(isVisible);
      const errors = [...scope.querySelectorAll(".error-banner")].filter(isVisible);
      const unavailable = [...scope.querySelectorAll("[data-companion-inspector-unavailable]")].filter(isVisible);
      if (success.length > 0 && (errors.length > 0 || unavailable.length > 0)) {
        contradictoryStatus.push({
          scope: selectorOf(scope),
          success: success.length,
          error: errors.length,
          unavailable: unavailable.length,
          selectors: {
            success: success.map(selectorOf),
            error: errors.map(selectorOf),
            unavailable: unavailable.map(selectorOf),
          },
          messages: success.map(textOf).slice(0, 3),
        });
      }
    }

    const excludedSelector =
      "input,button,select,textarea,option,optgroup,svg,img,canvas,video,audio,br,hr,progress,meter,script,style,link,meta,[role='button'],[role='textbox'],[role='combobox']";
    const nonTransparent = (color) => {
      if (!color || color === "transparent") return false;
      const slash = /\/\s*([0-9.]+)\s*\)/u.exec(color);
      if (slash !== null) return parseFloat(slash[1]) > 0;
      const match = /rgba?\(([^)]+)\)/u.exec(color);
      if (match === null) return true;
      const parts = match[1].split(",").map((part) => parseFloat(part.trim()));
      return parts.length < 4 || parts[3] > 0;
    };
    const hasVisibleBorder = (style) => {
      const sides = [
        [style.borderTopWidth, style.borderTopStyle, style.borderTopColor],
        [style.borderRightWidth, style.borderRightStyle, style.borderRightColor],
        [style.borderBottomWidth, style.borderBottomStyle, style.borderBottomColor],
        [style.borderLeftWidth, style.borderLeftStyle, style.borderLeftColor],
      ];
      return sides.some(
        ([width, borderStyle, color]) =>
          parseFloat(width) > 0 && borderStyle !== "none" && borderStyle !== "hidden" && nonTransparent(color),
      );
    };
    const allElements = [...document.querySelectorAll("body *")];
    const borderDepthByElement = new Map();
    let borderedElements = 0;
    let maxBorderedDepth = 0;
    let nestedAtOrAbove3 = 0;
    let deepestChains = [];
    for (const el of allElements) {
      if (el.matches(excludedSelector)) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      if (
        typeof el.checkVisibility === "function" &&
        !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
      )
        continue;
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") continue;
      if (!hasVisibleBorder(style)) continue;
      borderedElements += 1;
      let parentDepth = 0;
      let ancestor = el.parentElement;
      while (ancestor !== null && ancestor !== document.body && ancestor !== document.documentElement) {
        if (borderDepthByElement.has(ancestor)) {
          parentDepth = borderDepthByElement.get(ancestor);
          break;
        }
        ancestor = ancestor.parentElement;
      }
      const depth = parentDepth + 1;
      borderDepthByElement.set(el, depth);
      if (depth >= 3) nestedAtOrAbove3 += 1;
      if (depth > maxBorderedDepth) {
        maxBorderedDepth = depth;
        deepestChains = [];
      }
      if (depth >= 3 && depth === maxBorderedDepth && deepestChains.length < 3) {
        const chain = [];
        let node = el;
        while (node !== null && chain.length < depth) {
          if (borderDepthByElement.has(node)) chain.push(selectorOf(node));
          node = node.parentElement;
        }
        deepestChains.push(chain.reverse());
      }
    }

    const dialogs = [...document.querySelectorAll("dialog[open]")].filter(isVisible);
    let activeScopes;
    if (dialogs.length > 0) {
      activeScopes = dialogs;
    } else {
      const surfaces = [...document.querySelectorAll('section[data-testid$="-surface"], [data-testid$="-surface"]')].filter(
        (el) => !el.classList.contains("surface-slot-parked") && isVisible(el),
      );
      activeScopes =
        surfaces.length > 0 ? [...new Set(surfaces)] : [...document.querySelectorAll(".surface-content")].filter(isVisible);
    }
    const loadingText = [];
    const bareLoadingText = [];
    const seenLoading = new Set();
    const seenBare = new Set();
    for (const scope of activeScopes) {
      for (const el of scope.querySelectorAll(".loading-text")) {
        if (!isVisible(el) || seenLoading.has(el)) continue;
        seenLoading.add(el);
        loadingText.push({ selector: selectorOf(el), text: textOf(el) });
      }
      const candidates = [scope, ...scope.querySelectorAll("*")];
      for (const el of candidates) {
        if (el.classList.contains("loading-text") || seenBare.has(el) || !isVisible(el)) continue;
        const hasOwnLoadingText = [...el.childNodes].some(
          (node) => node.nodeType === 3 && (node.textContent ?? "").includes("加载中"),
        );
        if (!hasOwnLoadingText) continue;
        seenBare.add(el);
        bareLoadingText.push({ selector: selectorOf(el), text: textOf(el) });
      }
    }

    return {
      activeScopes: activeScopes.map(selectorOf),
      menus: menuFacts,
      underfilledMenus,
      drawerScopesExamined: scopeSet.size,
      contradictoryStatus,
      bordered: { elements: borderedElements, maxDepth: maxBorderedDepth, nestedAtOrAbove3, deepestChains },
      loading: { loadingText, bareLoadingText },
    };
  }

  async function auditVisualSeams(page, label) {
    let facts;
    try {
      facts = await page.evaluate(visualSeamFacts);
    } catch (error) {
      recordFact(`SEAM:${label}: AUDIT-FAILED ${String(error).split("\n")[0].slice(0, 200)}`);
      return { label, ok: false, error: String(error) };
    }
    const underfilled = facts.underfilledMenus.length;
    const contradictory = facts.contradictoryStatus.length;
    const loadingText = facts.loading.loadingText.length;
    const bareLoadingText = facts.loading.bareLoadingText.length;
    recordFact(
      `SEAM:${label}: summary openMenus=${facts.menus.length} underfilledMenus=${underfilled} drawerScopes=${facts.drawerScopesExamined} contradictoryStatus=${contradictory} borderedElements=${facts.bordered.elements} maxBorderedDepth=${facts.bordered.maxDepth} nestedAtOrAbove3=${facts.bordered.nestedAtOrAbove3} loadingText=${loadingText} bareLoadingText=${bareLoadingText} activeScopes=${JSON.stringify(facts.activeScopes)}`,
    );
    for (const menu of facts.underfilledMenus) {
      recordFact(
        `SEAM:${label}: WARN single-item-overflow-menu selector=${menu.selector} buttons=${menu.buttons} actionSelectors=${JSON.stringify(menu.actionSelectors)} labels=${JSON.stringify(menu.labels)}`,
      );
    }
    for (const conflict of facts.contradictoryStatus) {
      recordFact(
        `SEAM:${label}: WARN contradictory-status scope=${conflict.scope} success=${conflict.success} error=${conflict.error} unavailable=${conflict.unavailable} selectors=${JSON.stringify(conflict.selectors)} messages=${JSON.stringify(conflict.messages)}`,
      );
    }
    if (contradictory === 0) {
      recordFact(`SEAM:${label}: contradictory-status examined=${facts.drawerScopesExamined} findings=0`);
    }
    if (facts.activeScopes.length > 0 && facts.bordered.elements === 0) {
      recordFact(
        `SEAM:${label}: WARN zero-bordered-population activeScopes=${facts.activeScopes.length} borderedElements=0 — probe likely blind (check HiDPI subpixel widths / color parsing)`,
      );
    }
    if (facts.bordered.nestedAtOrAbove3 > 0) {
      recordFact(
        `SEAM:${label}: WARN bordered-container-nesting maxDepth=${facts.bordered.maxDepth} elementsAtOrAbove3=${facts.bordered.nestedAtOrAbove3} deepest=${JSON.stringify(facts.bordered.deepestChains)}`,
      );
    }
    if (loadingText > 0 || bareLoadingText > 0) {
      recordFact(
        `SEAM:${label}: WARN lingering-loading loadingText=${loadingText} selectors=${JSON.stringify(facts.loading.loadingText.map((entry) => entry.selector))} bareLoadingText=${bareLoadingText} bareSelectors=${JSON.stringify(facts.loading.bareLoadingText.map((entry) => entry.selector))}`,
      );
    }
    if (underfilled > 0) {
      recordFact(`SEAM:${label}: menu-actions examined=${facts.menus.length} underfilled=${underfilled}`);
    }
    return { label, ok: true, ...facts };
  }

  function parseShotSizeTag(file) {
    const base = path.basename(String(file));
    const match = /(?:^|[-_])(\d{3,4})x(\d{3,4})(?=[-_.]|$)/u.exec(base);
    if (match === null) return null;
    return { width: Number(match[1]), height: Number(match[2]) };
  }

  async function verifyShotSize(page, file) {
    const tagged = parseShotSizeTag(file);
    if (tagged === null) return null;
    const actual = await page.evaluate(() => ({ innerWidth: window.innerWidth, innerHeight: window.innerHeight }));
    const widthDelta = Math.abs(actual.innerWidth - tagged.width);
    const heightDelta = Math.abs(actual.innerHeight - tagged.height);
    if (widthDelta <= SHOT_SIZE_WARN_TOLERANCE_PX && heightDelta <= SHOT_SIZE_WARN_TOLERANCE_PX) {
      return { tagged, actual, widthDelta, heightDelta };
    }
    recordFact(
      `SHOT-SIZE:${file}: tagged=${tagged.width}x${tagged.height} actual=${actual.innerWidth}x${actual.innerHeight} delta=${widthDelta}x${heightDelta}`,
    );
    if (
      widthDelta > SHOT_SIZE_HARD_TOLERANCE_PX ||
      heightDelta > SHOT_SIZE_HARD_TOLERANCE_PX ||
      actual.innerWidth < windowConfig.minWidth ||
      actual.innerHeight < windowConfig.minHeight
    ) {
      throw new Error(
        `shot_size_mismatch:${file}:tagged=${tagged.width}x${tagged.height}:actual=${actual.innerWidth}x${actual.innerHeight}:min=${windowConfig.minWidth}x${windowConfig.minHeight}`,
      );
    }
    return { tagged, actual, widthDelta, heightDelta };
  }

  async function forEachWindowTier(page, body) {
    for (const size of [windowTiers.wide, windowTiers.default, windowTiers.min]) {
      await setWindowSize(page, size.width, size.height);
      await body(size);
    }
  }

  return {
    WINDOW_CONFIG: windowConfig,
    WINDOW_TIERS: windowTiers,
    setWindowSize,
    forEachWindowTier,
    auditVisualSeams,
    verifyShotSize,
  };
}

module.exports = {
  readWindowConfig,
  createWindowAndSeamHelpers,
};
