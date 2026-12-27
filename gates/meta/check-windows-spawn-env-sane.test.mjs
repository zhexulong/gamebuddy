// red-proof: inject  missing DOTNET_ADD_GLOBAL_TOOLS_TO_PATH and leaked/oversized PATH entries ->
//   `dotnet_cli_home_missing_path_optout`, `leaked_dotnet_home_path_entries`, and `path_exceeds_cmd_limit`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  CMD_PATH_CEILING,
  inspectDotnetCliHomeSource,
  inspectWindowsPathValue,
} from "./check-windows-spawn-env-sane.mjs";

const GATE_PATH = fileURLToPath(new URL("./check-windows-spawn-env-sane.mjs", import.meta.url));

test("inspectDotnetCliHomeSource rejects DOTNET_CLI_HOME without opt-out and accepts opt-out", () => {
  const missing = inspectDotnetCliHomeSource("a.mjs", 'DOTNET_CLI_HOME: resolve(tmp, "dotnet-home"),');
  assert.equal(missing.length, 1);
  assert.equal(missing[0].code, "dotnet_cli_home_missing_path_optout");

  const ok = inspectDotnetCliHomeSource(
    "b.mjs",
    'DOTNET_CLI_HOME: resolve(tmp, "dotnet-home"),\nDOTNET_ADD_GLOBAL_TOOLS_TO_PATH: "0",',
  );
  assert.deepEqual(ok, []);
});

test("inspectWindowsPathValue detects leaked .tmp dotnet-home entries and >8191 length", () => {
  const leaked = [
    "D:\\Program Files\\nodejs",
    "E:\\projects\\ai-game-companion\\.tmp\\windows-reparse-inspector\\dotnet-home\\.dotnet\\tools",
  ].join(";");
  const res = inspectWindowsPathValue(leaked, "test.PATH");
  assert.equal(res.leakedCount, 1);
  assert.ok(res.findings.some((f) => f.code === "leaked_dotnet_home_path_entries"));

  const huge = Array.from(
    { length: 260 },
    (_, i) => `C:\\tools\\entry-${String(i).padStart(3, "0")}-abcdef0123456789`,
  ).join(";");
  assert.ok(huge.length > CMD_PATH_CEILING);
  const hugeRes = inspectWindowsPathValue(huge, "huge.PATH");
  assert.ok(hugeRes.findings.some((f) => f.code === "path_exceeds_cmd_limit"));

  const clean = inspectWindowsPathValue("D:\\Program Files\\nodejs;C:\\Windows\\System32", "clean.PATH");
  assert.deepEqual(clean.findings, []);
});

test("gate CLI passes --self-check", () => {
  const out = execFileSync(process.execPath, [GATE_PATH, "--self-check"], { encoding: "utf8" });
  assert.match(out, /ok=true/);
  assert.match(out, /dotnet_cli_home_missing_path_optout/);
  assert.match(out, /leaked_dotnet_home_path_entries/);
});
