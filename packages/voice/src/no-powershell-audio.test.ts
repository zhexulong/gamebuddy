import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// source-invariant: packages/voice/src production sources and package root must never reintroduce Add-Type or PowerShell waveIn/waveOut audio scripts.
// source-expiry: never (permanent Win11 SAC readiness invariant for the voice gateway).

const PACKAGE_ROOT = fileURLToPath(new URL("..", import.meta.url));
const SOURCE_DIR = join(PACKAGE_ROOT, "src");

const FORBIDDEN_PATTERNS: readonly { code: string; pattern: RegExp }[] = [
  { code: "add_type_runtime_compile", pattern: /\bAdd-Type\b/iu },
  { code: "legacy_wavein_script", pattern: /windows-wavein\.ps1/iu },
  { code: "legacy_waveout_script", pattern: /windows-waveout\.ps1/iu },
  { code: "powershell_audio_spawn", pattern: /\bpowershell(?:\.exe)?\b|\bpwsh(?:\.exe)?\b/iu },
];

function scanText(text: string): string[] {
  const hits: string[] = [];
  for (const rule of FORBIDDEN_PATTERNS) {
    if (rule.pattern.test(text)) hits.push(rule.code);
  }
  return hits;
}

test("voice package scanner catches Add-Type and legacy wavein/waveout PowerShell scripts", () => {
  assert.deepEqual(scanText("Add-Type -TypeDefinition $src"), ["add_type_runtime_compile"]);
  assert.deepEqual(scanText("spawn('powershell.exe', ['-File', 'windows-wavein.ps1'])"), [
    "legacy_wavein_script",
    "powershell_audio_spawn",
  ]);
  assert.deepEqual(scanText("windows-waveout.ps1"), ["legacy_waveout_script"]);
  assert.deepEqual(scanText("spawn(helperPath, ['voice-capture', '--mode', 'list'])"), []);
});

test("packages/voice ships zero Add-Type or PowerShell audio scripts", () => {
  const rootEntries = readdirSync(PACKAGE_ROOT);
  const ps1Files = rootEntries.filter((name) => name.toLowerCase().endsWith(".ps1"));
  assert.deepEqual(ps1Files, [], `unexpected PowerShell scripts at packages/voice root: ${ps1Files.join(", ")}`);

  const srcFiles = readdirSync(SOURCE_DIR).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"));
  assert.ok(srcFiles.length > 0, "blocked: scanned zero voice production source files");

  const findings: string[] = [];
  for (const name of srcFiles) {
    const content = readFileSync(join(SOURCE_DIR, name), "utf8");
    for (const code of scanText(content)) {
      findings.push(`${name}:${code}`);
    }
  }
  assert.deepEqual(findings, []);
});
