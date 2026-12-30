import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  findCrossThreadDestroyFindings,
  findFsPromisesRealpathFindings,
  REALPATH_GUARDED_FILES,
} from "./check-windows-ci-env.mjs";

test("findFsPromisesRealpathFindings catches node:fs/promises realpath imports", () => {
  const root = mkdtempSync(join(tmpdir(), "win-ci-env-realpath-"));
  try {
    mkdirSync(join(root, "host/src"), { recursive: true });
    writeFileSync(
      join(root, "host/src/path-lock.ts"),
      'import { realpath, stat } from "node:fs/promises";\nexport { realpath, stat };\n',
      "utf8",
    );
    const findings = findFsPromisesRealpathFindings(root, ["host/src/path-lock.ts"]);
    assert.deepEqual(
      findings.map((finding) => ({ code: finding.code, file: finding.file })),
      [{ code: "fs_promises_realpath_expands_8dot3", file: "host/src/path-lock.ts" }],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("findFsPromisesRealpathFindings accepts callback node:fs realpath wrappers", () => {
  const root = mkdtempSync(join(tmpdir(), "win-ci-env-realpath-ok-"));
  try {
    mkdirSync(join(root, "host/src"), { recursive: true });
    writeFileSync(
      join(root, "host/src/extension-loader.ts"),
      'import { realpath as realpathCallback } from "node:fs";\nimport { readFile } from "node:fs/promises";\nexport { realpathCallback, readFile };\n',
      "utf8",
    );
    const findings = findFsPromisesRealpathFindings(root, ["host/src/extension-loader.ts"]);
    assert.deepEqual(findings, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("findCrossThreadDestroyFindings catches bare window.destroy() in a test and allows main-thread destroy", () => {
  const bad = [
    "#[test]",
    "fn close_test() {",
    "    let helper = std::thread::spawn(move || {",
    "        let _ = window.destroy();",
    "    });",
    "}",
  ].join("\n");
  const badFindings = findCrossThreadDestroyFindings(bad);
  assert.deepEqual(
    badFindings.map((finding) => ({ code: finding.code, line: finding.line })),
    [{ code: "cross_thread_webview_destroy_in_test", line: 4 }],
  );

  const good = [
    "#[test]",
    "fn close_test() {",
    "    let _ = handle.run_on_main_thread(move || {",
    "        if let Some(window) = handle.get_webview_window(LABEL) {",
    "            let _ = window.destroy();",
    "        }",
    "        handle.exit(0);",
    "    });",
    "}",
  ].join("\n");
  assert.deepEqual(findCrossThreadDestroyFindings(good), []);
});

test("repository guarded files carry zero Windows CI environment regressions", () => {
  assert.ok(REALPATH_GUARDED_FILES.length >= 2);
  assert.deepEqual(findFsPromisesRealpathFindings(process.cwd()), []);
});
