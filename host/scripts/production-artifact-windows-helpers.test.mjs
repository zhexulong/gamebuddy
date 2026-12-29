/**
 * The fixed Windows native helper pair, and the provenance that makes it an authority.
 *
 * A helper is admitted only by the fixed binary plus its canonical manifest; handwritten
 * all-passed probe evidence is not evidence, so the pair and manifest checks refuse a rewritten one.
 * The recheck journeys reconstruct the published helper origin from the same fixed facts, which is
 * where a tampered helper has to fail.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  productionConfig,
  withFixture,
  publishTestArtifactForFixture,
  emit,
  windowsNativeHelperDescriptor,
  addCanonicalWindowsNativeHelper,
} from "./production-artifact-fixtures.test-support.mjs";
import { recheckTestArtifactEntry, resolveTestArtifactEntry } from "./production-artifact-test-support.mjs";
import { verifyWindowsNativeHelperPair } from "./production-artifact.mjs";

test("Windows native helper provenance accepts only the fixed binary and canonical manifest", async () => {
  const root = await mkdtemp(join(tmpdir(), "gamebuddy-native-helper-provenance-"));
  const descriptor = windowsNativeHelperDescriptor;
  try {
    const pair = join(root, descriptor.destination); await mkdir(pair, { recursive: true });
    const binary = Buffer.from("fixed native helper"); const hash = createHash("sha256").update(binary).digest("hex");
    await writeFile(join(pair, descriptor.helper), binary);
    const manifest = {
      schemaVersion: "gamebuddy-win-helper-manifest/v1",
      schema: "gamebuddy-win-helper/v1",
      helperFileName: descriptor.helper,
      version: "0.1.0",
      target: "x86_64-pc-windows-msvc",
      crtStatic: true,
      sizeBytes: binary.length,
      sha256: hash,
      commands: ["version"],
    };
    await writeFile(join(pair, descriptor.manifest), `${JSON.stringify(manifest)}\n`);
    assert.equal((await verifyWindowsNativeHelperPair({ root, descriptor })).helperSha256, hash);
    await writeFile(join(pair, descriptor.manifest), "tampered\n");
    await assert.rejects(verifyWindowsNativeHelperPair({ root, descriptor }), /windows_native_helper_pair_invalid/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("recheck reconstructs fixed Windows native helper origins and rejects helper tampering", async (t) => {
  if (process.platform !== "win32") {
    t.skip("Windows-specific production helper provenance");
    return;
  }
  await withFixture(async (root) => {
    await addCanonicalWindowsNativeHelper(root);
    await writeFile(join(root, "production-artifact.config.json"), JSON.stringify(productionConfig({
      entryRoots: ["main.js"],
      resources: [],
      windowsNativeHelper: windowsNativeHelperDescriptor,
      externalRuntimeClosure: { kind: "declared_external_runtime_closure", packages: ["typebox"] },
    })));
    const outputRoot = join(root, "dist");
    await publishTestArtifactForFixture({ hostRoot: root, emittedRoot: await emit(root), outputRoot });
    const selected = await resolveTestArtifactEntry({ hostRoot: root, outputRoot, entry: "main.js" });
    const helperPath = `${windowsNativeHelperDescriptor.destination}/${windowsNativeHelperDescriptor.helper}`;
    assert.deepEqual(selected.entries.find((entry) => entry.path === helperPath)?.origin, {
      kind: windowsNativeHelperDescriptor.kind,
      destination: windowsNativeHelperDescriptor.destination,
      helper: windowsNativeHelperDescriptor.helper,
      manifest: windowsNativeHelperDescriptor.manifest,
      helperSha256: createHash("sha256").update(Buffer.from("canonical Windows native helper")).digest("hex"),
    });
    await assert.doesNotReject(recheckTestArtifactEntry({ hostRoot: root, selected }));
    await writeFile(join(selected.artifactRoot, windowsNativeHelperDescriptor.destination, windowsNativeHelperDescriptor.helper), "tampered helper");
    await assert.rejects(recheckTestArtifactEntry({ hostRoot: root, selected }), /windows_native_helper_pair_invalid/);
  });
});
