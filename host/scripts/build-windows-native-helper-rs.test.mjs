import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFile, lstat, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { after, before, test } from "node:test";
import {
  HELPER_FILE_NAME,
  MANIFEST_FILE_NAME,
  WINDOWS_NATIVE_HELPER_RS_MANIFEST_SCHEMA,
  buildWindowsNativeHelperRs,
  verifyWindowsNativeHelperRsPair,
} from "./build-windows-native-helper-rs.mjs";

const workspaceRoot = await mkdtemp(resolve(tmpdir(), "gamebuddy-win-helper-rs-"));
const fixtureRoot = resolve(workspaceRoot, "dist");
let staged;

before(async () => {
  staged = await buildWindowsNativeHelperRs({ outputRoot: fixtureRoot });
});

after(async () => {
  await rm(workspaceRoot, { recursive: true, force: true });
});

async function copyValidPair() {
  const root = await mkdtemp(resolve(workspaceRoot, "case-"));
  await copyFile(resolve(fixtureRoot, HELPER_FILE_NAME), resolve(root, HELPER_FILE_NAME));
  await copyFile(resolve(fixtureRoot, MANIFEST_FILE_NAME), resolve(root, MANIFEST_FILE_NAME));
  return root;
}

async function readManifest(root) {
  return JSON.parse(await readFile(resolve(root, MANIFEST_FILE_NAME), "utf8"));
}

async function writeManifest(root, manifest) {
  await writeFile(resolve(root, MANIFEST_FILE_NAME), `${JSON.stringify(manifest)}\n`, "utf8");
}

async function expectFailure(promise, code) {
  const error = await promise.then(
    () => undefined,
    (caught) => caught,
  );
  assert.ok(error instanceof Error, `expected rejection with ${code}`);
  assert.equal(error.message, code);
}

test("builds, stages, and verifies the real Rust helper pair", async () => {
  const helperBytes = await readFile(staged.helperPath);
  const manifestText = await readFile(staged.manifestPath, "utf8");
  const manifest = JSON.parse(manifestText);
  const actualSha256 = createHash("sha256").update(helperBytes).digest("hex");

  assert.deepEqual(Object.keys(manifest), [
    "schemaVersion",
    "schema",
    "helperFileName",
    "version",
    "target",
    "crtStatic",
    "sizeBytes",
    "sha256",
    "commands",
  ]);
  assert.equal(manifest.schemaVersion, WINDOWS_NATIVE_HELPER_RS_MANIFEST_SCHEMA);
  assert.equal(manifest.schema, "gamebuddy-win-helper/v1");
  assert.equal(manifest.helperFileName, HELPER_FILE_NAME);
  assert.equal(manifest.version, "0.4.0");
  assert.equal(manifest.target, "x86_64-pc-windows-msvc");
  assert.equal(manifest.crtStatic, true);
  assert.equal(manifest.commands.length, 16);
  assert.ok(manifest.commands.includes("voice-capture"));
  assert.ok(manifest.commands.includes("voice-playback"));
  assert.equal(manifest.sizeBytes, helperBytes.length);
  assert.equal(manifest.sha256, actualSha256);
  assert.ok(manifest.sizeBytes < 1_000_000, "static helper artifact must stay under 1 MB");
  assert.equal(manifestText, `${JSON.stringify(manifest)}\n`);
  assert.deepEqual((await readdir(fixtureRoot)).sort(), [HELPER_FILE_NAME, MANIFEST_FILE_NAME].sort());
  assert.equal(staged.version, "0.4.0");
  assert.equal(staged.crtStatic, true);
  assert.equal(staged.commands.length, 16);
  assert.ok(staged.commands.includes("voice-capture"));
  assert.ok(staged.commands.includes("voice-playback"));
  assert.equal(staged.sha256, actualSha256);

  const verified = await verifyWindowsNativeHelperRsPair({ root: fixtureRoot });
  assert.equal(verified.version, "0.4.0");
  assert.equal(verified.crtStatic, true);
  assert.equal(verified.commands.length, 16);
  assert.ok(verified.commands.includes("voice-capture"));
  assert.ok(verified.commands.includes("voice-playback"));
  assert.equal(verified.sha256, actualSha256);
  assert.equal(verified.sizeBytes, helperBytes.length);
  assert.deepEqual(verified.manifest, manifest);
});

test("rejects missing helper or missing manifest as pair invalid", async () => {
  const withoutHelper = await copyValidPair();
  await rm(resolve(withoutHelper, HELPER_FILE_NAME));
  await expectFailure(verifyWindowsNativeHelperRsPair({ root: withoutHelper }), "windows_native_helper_pair_invalid");

  const withoutManifest = await copyValidPair();
  await rm(resolve(withoutManifest, MANIFEST_FILE_NAME));
  await expectFailure(verifyWindowsNativeHelperRsPair({ root: withoutManifest }), "windows_native_helper_pair_invalid");
});

test("rejects a tampered helper byte as digest mismatch", async () => {
  const root = await copyValidPair();
  const helperPath = resolve(root, HELPER_FILE_NAME);
  const bytes = await readFile(helperPath);
  bytes[Math.floor(bytes.length / 2)] ^= 0xff;
  await writeFile(helperPath, bytes);
  await expectFailure(verifyWindowsNativeHelperRsPair({ root }), "windows_native_helper_digest_mismatch");
});

test("rejects a wrong manifest size as size mismatch", async () => {
  const root = await copyValidPair();
  const manifest = await readManifest(root);
  manifest.sizeBytes -= 1;
  await writeManifest(root, manifest);
  await expectFailure(verifyWindowsNativeHelperRsPair({ root }), "windows_native_helper_size_mismatch");
});

test("rejects non-static CRT as crt not static", async () => {
  const root = await copyValidPair();
  const manifest = await readManifest(root);
  manifest.crtStatic = false;
  await writeManifest(root, manifest);
  await expectFailure(verifyWindowsNativeHelperRsPair({ root }), "windows_native_helper_crt_not_static");
});

test("rejects extra, missing, or malformed manifest shapes as manifest invalid", async () => {
  const base = await readManifest(fixtureRoot);

  const writers = [
    (root, manifest) => writeManifest(root, { ...manifest, extra: true }),
    (root, manifest) => {
      const copy = { ...manifest };
      delete copy.commands;
      return writeManifest(root, copy);
    },
    (root, manifest) => writeManifest(root, { ...manifest, target: "x86_64-unknown-linux-gnu" }),
    (root, manifest) => writeManifest(root, { ...manifest, helperFileName: "other.exe" }),
    async (root) => {
      await writeFile(resolve(root, MANIFEST_FILE_NAME), "{", "utf8");
    },
  ];
  for (const writer of writers) {
    const root = await copyValidPair();
    await writer(root, { ...base, commands: [...base.commands] });
    await expectFailure(verifyWindowsNativeHelperRsPair({ root }), "windows_native_helper_manifest_invalid");
  }
});

test("rejects a directory symlink or junction root as a reparse point", async () => {
  const target = await copyValidPair();
  const parent = await mkdtemp(resolve(workspaceRoot, "link-"));
  const linkedRoot = resolve(parent, process.platform === "win32" ? "junction" : "symlink");
  await symlink(target, linkedRoot, process.platform === "win32" ? "junction" : "dir");
  assert.equal((await lstat(linkedRoot)).isSymbolicLink(), true);
  await expectFailure(verifyWindowsNativeHelperRsPair({ root: linkedRoot }), "windows_native_helper_reparse_rejected");
});
