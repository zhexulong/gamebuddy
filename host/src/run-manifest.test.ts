import assert from "node:assert/strict";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { canonicalTestRoot } from "./test-support/canonical-test-root.test-support.js";
import type { IntegrationActionPolicy } from "./game-integration-adapter.js";
import { type CompanionRunManifest, writeOrVerifyRunManifest } from "./run-manifest.js";
import type { RuntimePaths } from "./runtime.js";

const manifest: CompanionRunManifest = {
  schemaVersion: 1,
  identity: { playerId: "player_01", companionId: "companion_01", continuityId: "continuity_01" },
  runtime: { pi: "test", magicContext: "test" },
  model: { provider: null, modelId: null, thinkingLevel: null },
  gameplaySubagentModel: null,
  actionRegistryRevision: "revision_01",
  actionPolicy: { policyVersion: 1, deniedActions: [], deniedFamilies: [] } satisfies IntegrationActionPolicy,
  mountedTools: ["companion_status"],
  knowledge: { mounted: false, gameVersion: null, bundleVersion: null },
  identityProfile: { profileId: "profile_01", revision: 1, canonicalHash: "a".repeat(64) },
  worldBook: null,
  presentation: null,
  featureFlags: {
    gameplaySubagent: false,
    magicContextMemoryDomain: "ongoing-interaction",
    magicContextMemoryEnabled: true,
    magicContextAutoPromoteEnabled: false,
    magicContextAutoSearchEnabled: false,
  },
};

const temporaryRoots: string[] = [];

test.after(async () => {
  for (const root of temporaryRoots) await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function paths(): Promise<RuntimePaths> {
  const root = await canonicalTestRoot("gamebuddy-run-manifest-");
  temporaryRoots.push(root);
  return {
    root,
    runtimeCwd: root,
    agentDir: join(root, "pi-agent"),
    sessionDir: join(root, "sessions"),
    identityProfilePath: join(root, "identity-profile.json"),
    identityProfileBindingPath: join(root, "identity-profile-binding.json"),
    runManifestPath: join(root, "companion-run-manifest.json"),
  };
}

test("run manifest writes once atomically and verifies stable immutable configuration", async () => {
  const runtimePaths = await paths();
  await writeOrVerifyRunManifest(runtimePaths, manifest);
  await writeOrVerifyRunManifest(runtimePaths, manifest);
  assert.deepEqual(JSON.parse(await readFile(runtimePaths.runManifestPath, "utf8")), manifest);
});

test("run manifest surfaces malformed and corrupt persisted data as a public invalid-manifest error", async () => {
  const runtimePaths = await paths();
  for (const contents of ["{ truncated", '{"key":1,"key":2}']) {
    await writeFile(runtimePaths.runManifestPath, contents, "utf8");
    await assert.rejects(() => writeOrVerifyRunManifest(runtimePaths, manifest), { message: "invalid_run_manifest" });
  }
});

test("run manifest preserves configuration mismatch semantics", async () => {
  const runtimePaths = await paths();
  await writeFile(runtimePaths.runManifestPath, JSON.stringify(manifest), "utf8");
  await assert.rejects(() => writeOrVerifyRunManifest(runtimePaths, { ...manifest, mountedTools: ["other_tool"] }), {
    message: "run_manifest_mismatch",
  });
});

test("run manifest accepts a root whose player-authored book, presentation and profile changed after first mount", async () => {
  const runtimePaths = await paths();
  await writeOrVerifyRunManifest(runtimePaths, manifest);
  const edited: CompanionRunManifest = {
    ...manifest,
    identityProfile: { profileId: "profile_01", revision: 2, canonicalHash: "b".repeat(64) },
    worldBook: { worldBookId: "book_01", revision: 1, canonicalHash: "c".repeat(64) },
    presentation: { locale: "en-US", text: true, speech: null },
  };

  await writeOrVerifyRunManifest(runtimePaths, edited);

  assert.deepEqual(JSON.parse(await readFile(runtimePaths.runManifestPath, "utf8")), edited);
  await assert.rejects(() => writeOrVerifyRunManifest(runtimePaths, { ...edited, mountedTools: ["other_tool"] }), {
    message: "run_manifest_mismatch",
  });
});

/**
 * The model is recorded, not verified: it names the player's activated connection, which a player
 * changes after the fact - and a fresh install changes it exactly once, on the way from "no model,
 * it opened anyway" to "connection added". Verifying it would refuse to reopen the very root the
 * product had just told the player how to fix.
 */
test("run manifest accepts a root whose player activated a connection after the first mount", async () => {
  const runtimePaths = await paths();
  await writeOrVerifyRunManifest(runtimePaths, manifest);
  const withConnection: CompanionRunManifest = {
    ...manifest,
    model: { provider: "deepseek", modelId: "deepseek-v4-pro", thinkingLevel: "high" },
  };
  await writeOrVerifyRunManifest(runtimePaths, withConnection);
  // …and the record names the model the run now uses, rather than the one it first opened with.
  assert.deepEqual(JSON.parse(await readFile(runtimePaths.runManifestPath, "utf8")), withConnection);
  // Every other field is still immutable: the same change to one of those still refuses.
  await assert.rejects(
    () => writeOrVerifyRunManifest(runtimePaths, { ...withConnection, actionRegistryRevision: "other" }),
    {
      message: "run_manifest_mismatch",
    },
  );
});

test("run manifest serializes concurrent identical initialization without corrupting its immutable binding", async () => {
  const runtimePaths = await paths();
  await Promise.all(Array.from({ length: 8 }, () => writeOrVerifyRunManifest(runtimePaths, manifest)));
  assert.deepEqual(JSON.parse(await readFile(runtimePaths.runManifestPath, "utf8")), manifest);
});
