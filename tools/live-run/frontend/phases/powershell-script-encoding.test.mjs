// The live-run kit runs its Windows phases through Windows PowerShell 5.1, which reads a BOM-less
// UTF-8 script with the system ANSI code page. On an English runner (code page 1252) the UTF-8 bytes
// for an em dash decode to a smart closing quote, and PowerShell treats that as the end of a string:
// `pin.ps1` failed to parse before running a single line, so every pin test saw an absent log.
//
// The property this guards is behavioural: every script the kit hands to Windows PowerShell must
// parse byte-for-byte when its bytes are decoded the way Windows PowerShell 5.1 decodes them.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { canonicalTestRoot, removeTestRoot } from "../../../lib/canonical-test-root.mjs";

const FRONTEND_ROOT = fileURLToPath(new URL("..", import.meta.url));
const PS_PARSE = fileURLToPath(new URL("../probes/ps-parse.ps1", import.meta.url));

function powershellScripts(directory) {
  const found = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...powershellScripts(path));
    else if (entry.name.endsWith(".ps1")) found.push(path);
  }
  return found.sort();
}

/** Decode a script the way Windows PowerShell 5.1 does on an English host (ANSI code page 1252). */
function asAnsiDecoded(source) {
  return new TextDecoder("windows-1252").decode(source);
}

function parseScripts(scripts) {
  const root = canonicalTestRoot("ps-script-encoding-");
  try {
    const files = scripts.map((script, index) => {
      const path = join(root, `${index}-${script.name}`);
      // UTF-8 BOM so the parser reads the decoded characters, not another ANSI decode.
      writeFileSync(path, `\uFEFF${asAnsiDecoded(readFileSync(script.path))}`, "utf8");
      return path;
    });
    const result = spawnSync(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", PS_PARSE, ...files],
      { encoding: "utf8", windowsHide: true },
    );
    return { ...result, files };
  } finally {
    removeTestRoot(root);
  }
}

const nonWindows = { skip: process.platform !== "win32" ? "Windows PowerShell 5.1 is only present on Windows" : false };

test("every live-run PowerShell script parses when Windows PowerShell decodes it as ANSI", nonWindows, () => {
  const scripts = powershellScripts(FRONTEND_ROOT).map((path) => ({ path, name: path.replace(/.*[\\/]/u, "") }));
  assert.ok(scripts.length > 0, `no PowerShell script found under ${FRONTEND_ROOT}`);
  const result = parseScripts(scripts);
  assert.equal(
    result.status,
    0,
    `a Windows PowerShell script does not parse under the English ANSI code page:\n${result.stdout}${result.stderr}`,
  );
  const okLines = result.stdout
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.startsWith("OK "));
  assert.equal(okLines.length, scripts.length, `every script must be reported OK:\n${result.stdout}`);
});

test("the ANSI parse check refuses a script with an unterminated string", nonWindows, () => {
  const root = canonicalTestRoot("ps-script-encoding-falsifier-");
  try {
    const bad = join(root, "bad.ps1");
    // Smart-quote lexing differs between Windows PowerShell builds, so the falsifier
    // uses syntax every parser rejects after the same ANSI round-trip.
    writeFileSync(bad, '$line = "unterminated\nWrite-Output $line\n', "utf8");
    const result = parseScripts([{ path: bad, name: "bad.ps1" }]);
    assert.equal(result.status, 1, `the malformed script should fail ANSI parse:\n${result.stdout}${result.stderr}`);
    assert.match(result.stdout, /parseErrors=[1-9]/u);
  } finally {
    removeTestRoot(root);
  }
});
