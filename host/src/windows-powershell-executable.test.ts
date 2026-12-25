import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";

import { requireWindowsPowerShell, resolveWindowsPowerShell } from "./windows-powershell-executable.js";

test("requireWindowsPowerShell resolves the absolute SystemRoot executable", () => {
  const executable = requireWindowsPowerShell({ SystemRoot: "C:\\Windows" });
  assert.equal(executable, join("C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"));
});

test("requireWindowsPowerShell fails closed without SystemRoot instead of falling back to PATH", () => {
  assert.equal(resolveWindowsPowerShell({}), undefined);
  assert.throws(() => requireWindowsPowerShell({}), /windows_powershell_unavailable/);
});
