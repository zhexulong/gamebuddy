// source-invariant: the Host writer `player-preference-store.ts` declares the stored preference record keys and the
// Rust desktop launcher `voice_supervisor.rs` declares the keys it consumes, across a TS/Rust boundary with no
// shared schema manifest; only reading both source declarations can prove every consumed key is written.
// source-expiry: delete this test when a shared generated schema manifest replaces the two hand-declared key lists.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const writerSourcePath = resolve(repositoryRoot, "host", "src", "settings", "player-preference-store.ts");
const rustSourcePath = resolve(repositoryRoot, "desktop-tauri", "src", "voice_supervisor.rs");

const KEY_ARRAY_CONSTANT = /\bconst\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*\[([^\]]*)\]\s*as\s+const\s*;/gu;
const EXACT_KEY_CALL_START = /!\s*hasExactKeys\s*\(/gu;
const STRING_KEY_LITERAL = /"([A-Za-z][A-Za-z0-9]*)"/gu;
const IDENTIFIER = /\b([A-Za-z_$][A-Za-z0-9_$]*)\b/gu;
const RUST_CONSUMED_KEYS = /\bVOICE_PREFERENCE_CONSUMED_KEYS\s*:\s*\[[^\]]*\]\s*=\s*\[([^\]]*)\]\s*;/u;

function extractKeyArrayConstants(source: string): Map<string, string[]> {
  const constants = new Map<string, string[]>();
  for (const match of source.matchAll(KEY_ARRAY_CONSTANT)) {
    const name = match[1]!;
    const keys = [...match[2]!.matchAll(STRING_KEY_LITERAL)].map((literal) => literal[1]!);
    constants.set(name, keys);
  }
  return constants;
}

function extractExactKeyCallArguments(source: string): string[] {
  const calls: string[] = [];
  for (const match of source.matchAll(EXACT_KEY_CALL_START)) {
    const open = source.indexOf("(", match.index ?? 0);
    let depth = 0;
    for (let index = open; index < source.length; index += 1) {
      const character = source[index];
      if (character === "(") depth += 1;
      else if (character === ")") {
        depth -= 1;
        if (depth === 0) {
          calls.push(source.slice(open + 1, index));
          break;
        }
      }
    }
  }
  return calls;
}

function keyNamesIn(argumentsText: string, keyArrays: ReadonlyMap<string, string[]>): string[] {
  const keys = [...argumentsText.matchAll(STRING_KEY_LITERAL)].map((literal) => literal[1]!);
  const identifiers = new Set([...argumentsText.matchAll(IDENTIFIER)].map((match) => match[1]!));
  for (const [name, arrayKeys] of keyArrays) {
    if (identifiers.has(name)) keys.push(...arrayKeys);
  }
  return [...new Set(keys)];
}

function extractHostWriterStoredKeys(source: string, sourcePath: string): string[] {
  const keyArrays = extractKeyArrayConstants(source);
  const storedShapes = extractExactKeyCallArguments(source)
    .map((argumentsText) => keyNamesIn(argumentsText, keyArrays))
    .filter((keys) => keys.includes("schemaVersion"));
  assert.equal(
    storedShapes.length,
    1,
    `player_preference_writer_shape_not_found: expected one stored-record key check in ${sourcePath}, found ${storedShapes.length}`,
  );
  const keys = storedShapes[0]!;
  assert.ok(
    keys.length > 0,
    `player_preference_writer_shape_empty: the stored-record key check in ${sourcePath} named no keys`,
  );
  return keys;
}

function extractRustConsumedKeys(source: string): string[] {
  const match = RUST_CONSUMED_KEYS.exec(source);
  assert.ok(match !== null, "VOICE_PREFERENCE_CONSUMED_KEYS declaration was not found in voice_supervisor.rs");
  const keys = [...match[1]!.matchAll(STRING_KEY_LITERAL)].map((literal) => literal[1]!);
  assert.ok(keys.length > 0, "VOICE_PREFERENCE_CONSUMED_KEYS must name at least one consumed key");
  return keys;
}

function consumedKeysMissingFromWriter(consumed: readonly string[], writerStored: readonly string[]): string[] {
  const stored = new Set(writerStored);
  return consumed.filter((key) => !stored.has(key));
}

function playerPreferenceRecordShapeDrift(missing: readonly string[], sourcePath: string): string {
  return `player_preference_record_shape_drift: the launcher consumes [${missing.join(",")}], which ${sourcePath} never stores`;
}

function loadRecordShape(): Readonly<{ writerKeys: string[]; consumedKeys: string[] }> {
  const writerKeys = extractHostWriterStoredKeys(readFileSync(writerSourcePath, "utf8"), writerSourcePath);
  const consumedKeys = extractRustConsumedKeys(readFileSync(rustSourcePath, "utf8"));
  return { writerKeys, consumedKeys };
}

test("every key the Rust voice supervisor consumes is stored by the Host preference writer", () => {
  const { writerKeys, consumedKeys } = loadRecordShape();
  assert.equal(
    consumedKeys.length,
    11,
    `player_preference_consumed_key_count_drift: expected 11 consumed keys, found ${consumedKeys.length}`,
  );
  const missing = consumedKeysMissingFromWriter(consumedKeys, writerKeys);
  assert.deepEqual(missing, [], playerPreferenceRecordShapeDrift(missing, writerSourcePath));
});

test("negative self-check flags an extra invented Rust consumed key as player_preference_record_shape_drift", () => {
  const { writerKeys, consumedKeys } = loadRecordShape();
  const inventedKey = "rustOnlyInventedPreferenceKey";
  const drifted = consumedKeysMissingFromWriter([...consumedKeys, inventedKey], writerKeys);
  assert.deepEqual(drifted, [inventedKey]);
  const message = playerPreferenceRecordShapeDrift(drifted, writerSourcePath);
  assert.match(message, /player_preference_record_shape_drift/u);
  assert.ok(message.includes(inventedKey), "drift message must name the offending key");
});
