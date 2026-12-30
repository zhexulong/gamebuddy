#!/usr/bin/env node
/**
 * Local pre-push check for GitHub Windows runner environment failures that
 * normal local dev hides:
 *   1. Windows 8.3 short-path TEMP/TMP (like RUNNER~1) breaking realpath checks
 *   2. Format ratchet drift (including files pre-commit skips for U+2716 bytes)
 *   3. Cross-thread Tauri WebviewWindow::destroy() inside Rust tests
 *
 * Usage:
 *   node tools/scripts/check-windows-ci-env.mjs [--skip-format] [--skip-short-path]
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = resolve(dirname(SCRIPT_PATH), "..", "..");

export const SHORT_PATH_HOST_TESTS = Object.freeze([
  "host/dist-test/settings/voice-provider-store.test.js",
  "host/dist-test/composition/companion-session-reflection.test.js",
  "host/dist-test/extensions/extension-loader.test.js",
]);

export const REALPATH_GUARDED_FILES = Object.freeze(["host/src/path-lock.ts", "host/src/extension-loader.ts"]);

// red-proof: inject  `import { realpath } from "node:fs/promises"` in a fixture `host/src/path-lock.ts` and a bare `window.destroy()` inside a `#[test]` -> `fs_promises_realpath_expands_8dot3` and `cross_thread_webview_destroy_in_test` in check-windows-ci-env.test.mjs
// source-invariant: Windows 8.3 short-path safety in host/src/{path-lock,extension-loader}.ts and main-thread-only WebviewWindow::destroy() in desktop-tauri tests.
// source-expiry: retire once Node's node:fs/promises realpath preserves Windows 8.3 spellings and CI runs on non-short temp paths.

export function findFsPromisesRealpathFindings(rootDir, files = REALPATH_GUARDED_FILES) {
  const findings = [];
  for (const relPath of files) {
    const absPath = resolve(rootDir, relPath);
    if (!existsSync(absPath)) continue;
    const text = readFileSync(absPath, "utf8");
    if (/import\s*\{[^}]*\brealpath\b[^}]*\}\s*from\s*["']node:fs\/promises["']/u.test(text)) {
      findings.push({
        code: "fs_promises_realpath_expands_8dot3",
        file: relPath,
        detail: "Use callback node:fs realpath wrapper so Windows 8.3 short paths (RUNNER~1) stay aligned.",
      });
    }
  }
  return findings;
}

export function findCrossThreadDestroyFindings(sourceText, relPath = "desktop-tauri/src/main.rs") {
  const findings = [];
  const lines = sourceText.split(/\r?\n/u);
  let inTest = false;
  let inMainThread = false;
  let mainThreadDepth = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (/^\s*#\[test\]/u.test(line)) {
      inTest = true;
      inMainThread = false;
      mainThreadDepth = 0;
    }
    if (!inTest) continue;
    if (line.includes("run_on_main_thread(")) {
      inMainThread = true;
      mainThreadDepth = 0;
    }
    if (inMainThread) {
      for (const ch of line) {
        if (ch === "{") mainThreadDepth += 1;
        else if (ch === "}") mainThreadDepth -= 1;
      }
      if (mainThreadDepth <= 0 && line.includes("}")) {
        inMainThread = false;
      }
    }
    if (/\bwindow\.destroy\(\)/u.test(line) && !inMainThread) {
      findings.push({
        code: "cross_thread_webview_destroy_in_test",
        file: relPath,
        line: index + 1,
        detail: "Run window.destroy() inside handle.run_on_main_thread(...) to avoid Win32 CI deadlocks.",
      });
    }
  }
  return findings;
}

function resolveWindowsShortPath(longDir) {
  const result = spawnSync("cmd.exe", ["/d", "/c", `for %I in ("${longDir}") do @echo %~sI`], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 10_000,
  });
  if (result.status !== 0) return null;
  const candidate = result.stdout.trim().split(/\r?\n/u).at(-1)?.trim() ?? "";
  return candidate.includes("~") && existsSync(candidate) ? candidate : null;
}

function createShortPathFixture() {
  const longParent = mkdtempSync(join(tmpdir(), "GameBuddyShortPathFixture-"));
  const longDir = join(longParent, "runner-short-path-temp");
  mkdirSync(longDir, { recursive: true });
  const direct = resolveWindowsShortPath(longDir);
  if (direct !== null) return { cleanupDir: longParent, shortDir: direct };
  rmSync(longParent, { recursive: true, force: true });

  const programDataShort = "C:\\PROGRA~3";
  if (existsSync(programDataShort)) {
    const fallbackParent = mkdtempSync(join(programDataShort, "gb-win-ci-"));
    const shortDir = resolveWindowsShortPath(fallbackParent);
    if (shortDir !== null) return { cleanupDir: fallbackParent, shortDir };
    rmSync(fallbackParent, { recursive: true, force: true });
  }
  return null;
}

export function runShortPathSuite(rootDir = REPO_ROOT) {
  if (process.platform !== "win32") {
    return { status: "not_measured", reason: "not_win32", examined: 0 };
  }
  const missing = SHORT_PATH_HOST_TESTS.filter((rel) => !existsSync(resolve(rootDir, rel)));
  if (missing.length > 0) {
    return { status: "not_measured", reason: `host_dist_test_missing:${missing.join(",")}`, examined: 0 };
  }
  const fixture = createShortPathFixture();
  if (fixture === null) {
    return { status: "not_measured", reason: "8dot3_short_names_unavailable", examined: 0 };
  }
  try {
    const { shortDir } = fixture;
    const result = spawnSync(
      process.execPath,
      ["--test", ...SHORT_PATH_HOST_TESTS.map((rel) => resolve(rootDir, rel))],
      {
        cwd: rootDir,
        encoding: "utf8",
        windowsHide: true,
        timeout: 120_000,
        env: { ...process.env, TEMP: shortDir, TMP: shortDir },
      },
    );
    const tail = `${result.stdout ?? ""}\n${result.stderr ?? ""}`.trim().split(/\r?\n/u).slice(-8).join("\n");
    return {
      status: result.status === 0 ? "passed" : "failed",
      shortDir,
      examined: SHORT_PATH_HOST_TESTS.length,
      exitCode: result.status,
      tail,
    };
  } finally {
    rmSync(fixture.cleanupDir, { recursive: true, force: true });
  }
}

export function runFormatRatchetCheck(rootDir = REPO_ROOT) {
  const result = spawnSync(process.execPath, [resolve(rootDir, "tools/scripts/check-format-ratchet.mjs")], {
    cwd: rootDir,
    encoding: "utf8",
    windowsHide: true,
    timeout: 60_000,
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
  return {
    status: result.status === 0 ? "passed" : "failed",
    exitCode: result.status,
    output,
  };
}

function main(argv = process.argv.slice(2)) {
  const skipFormat = argv.includes("--skip-format");
  const skipShortPath = argv.includes("--skip-short-path");

  const staticFindings = [...findFsPromisesRealpathFindings(REPO_ROOT)];
  const desktopMain = resolve(REPO_ROOT, "desktop-tauri/src/main.rs");
  if (existsSync(desktopMain)) {
    staticFindings.push(...findCrossThreadDestroyFindings(readFileSync(desktopMain, "utf8")));
  }

  const format = skipFormat ? { status: "not_measured", reason: "skipped_by_flag" } : runFormatRatchetCheck(REPO_ROOT);
  const shortPath = skipShortPath
    ? { status: "not_measured", reason: "skipped_by_flag", examined: 0 }
    : runShortPathSuite(REPO_ROOT);

  const failed = staticFindings.length > 0 || format.status === "failed" || shortPath.status === "failed";
  const report = {
    gate: "check-windows-ci-env",
    status: failed ? "failed" : "passed",
    examined: REALPATH_GUARDED_FILES.length + (existsSync(desktopMain) ? 1 : 0) + (shortPath.examined ?? 0),
    staticFindings,
    format,
    shortPath,
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exit(failed ? 1 : 0);
}

const isEntrypoint = process.argv[1] && resolve(process.argv[1]) === resolve(SCRIPT_PATH);
if (isEntrypoint) main();
