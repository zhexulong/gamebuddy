// The deployed runtime closure is cached by content, because `pnpm deploy` is the
// one step of the release-shaped build that reaches a package registry. These
// tests hold the two halves of that claim: the key follows the deploy's inputs,
// and a stored tree is reused only while it still hashes to its own record.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  closureCacheIdentity,
  readVerifiedClosureCache,
  stageDeclaredRuntimeClosure,
  writeClosureCache,
} from "./production-artifact-closure-staging.mjs";

const TEST_ARTIFACT = /(?:^|\/)(?:[^/]*\.(?:test|test-support)(?:\.[^/]+)?|test-fixtures)(?:\/|$)/i;
const ONNX_WIN32_X64_BINARIES = [
  "onnxruntime-node/bin/napi-v6/win32/x64/DirectML.dll",
  "onnxruntime-node/bin/napi-v6/win32/x64/dxcompiler.dll",
  "onnxruntime-node/bin/napi-v6/win32/x64/dxil.dll",
  "onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime.dll",
  "onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime_binding.node",
];
const ONNX_PRUNED_BINARIES = [
  "onnxruntime-node/bin/napi-v6/win32/arm64/DirectML.dll",
  "onnxruntime-node/bin/napi-v6/win32/arm64/dxcompiler.dll",
  "onnxruntime-node/bin/napi-v6/win32/arm64/dxil.dll",
  "onnxruntime-node/bin/napi-v6/win32/arm64/onnxruntime.dll",
  "onnxruntime-node/bin/napi-v6/win32/arm64/onnxruntime_binding.node",
  "onnxruntime-node/bin/napi-v6/linux/x64/libonnxruntime.so.1",
  "onnxruntime-node/bin/napi-v6/linux/x64/onnxruntime_binding.node",
  "onnxruntime-node/bin/napi-v6/linux/arm64/libonnxruntime.so.1",
  "onnxruntime-node/bin/napi-v6/linux/arm64/onnxruntime_binding.node",
  "onnxruntime-node/bin/napi-v6/darwin/arm64/libonnxruntime.1.30.0.dylib",
  "onnxruntime-node/bin/napi-v6/darwin/arm64/libonnxruntime.1.dylib",
  "onnxruntime-node/bin/napi-v6/darwin/arm64/onnxruntime_binding.node",
];
const ONNX_PRESERVED_GLUE = [
  "onnxruntime-node/package.json",
  "onnxruntime-node/README.md",
  "onnxruntime-node/dist/index.js",
  "onnxruntime-node/dist/index.js.map",
  "onnxruntime-node/lib/index.ts",
  "onnxruntime-node/script/install.js",
  "onnxruntime-web/package.json",
  "onnxruntime-web/dist/ort.min.mjs",
  "onnxruntime-web/dist/ort.node.min.mjs",
  "onnxruntime-web/dist/ort-wasm-simd-threaded.wasm",
  "onnxruntime-web/lib/wasm/wasm-core-impl.ts",
  "onnxruntime-common/package.json",
  "onnxruntime-common/dist/index.js",
  "other-package/package.json",
  "other-package/bin/linux/x64/foreign.node",
];
const onnxFixtureBytes = (path) => Buffer.byteLength(`onnx-fixture:${path}\n`);

async function onnxFixture() {
  const tree = await fixture();
  const all = [...ONNX_WIN32_X64_BINARIES, ...ONNX_PRUNED_BINARIES, ...ONNX_PRESERVED_GLUE];
  for (const path of all) {
    const destination = join(tree.deployedModules, ...path.split("/"));
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, `onnx-fixture:${path}\n`);
  }
  const cacheRoot = join(tree.root, "cache");
  const identity = await closureCacheIdentity({ hostRoot: tree.hostRoot, cacheRoot });
  await writeClosureCache({ cacheDir: identity.cacheDir, key: identity.key, deployedModules: tree.deployedModules });
  return { ...tree, all, cacheRoot, ...identity };
}

async function regularFilesUnder(root, prefix = "") {
  const result = [];
  for (const entry of await readdir(resolve(root, prefix), { withFileTypes: true })) {
    const item = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) result.push(...await regularFilesUnder(root, item));
    else if (entry.isFile()) result.push(item);
  }
  return result.sort();
}

/** A Host root whose deploy inputs are small enough to hash, plus the tree a deploy would leave. */
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "gb-closure-cache-"));
  const repositoryRoot = join(root, "repo");
  await mkdir(join(repositoryRoot, "host"), { recursive: true });
  await writeFile(join(repositoryRoot, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n  - host\n");
  await writeFile(join(repositoryRoot, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  await writeFile(join(repositoryRoot, "package.json"), `${JSON.stringify({ name: "fixture-root", private: true })}\n`);
  await writeFile(join(repositoryRoot, "host", "package.json"),
    `${JSON.stringify({ name: "@gamebuddy/companion-host", dependencies: { typebox: "1.1.38" } })}\n`);
  const deployedModules = join(root, "deployed", "node_modules");
  await mkdir(join(deployedModules, "typebox"), { recursive: true });
  await writeFile(join(deployedModules, "typebox", "package.json"), `${JSON.stringify({ name: "typebox", version: "1.1.38" })}\n`);
  await writeFile(join(deployedModules, "typebox", "index.js"), "export {};\n");
  return { root, repositoryRoot, hostRoot: join(repositoryRoot, "host"), deployedModules,
    cleanup: async () => await rm(root, { recursive: true, force: true }) };
}

test("closureCacheIdentity includes workspace:* dependencies declared in pnpm-workspace.yaml", async () => {
  const tree = await fixture();
  try {
    const cacheRoot = join(tree.root, "cache");
    const protoDir = join(tree.repositoryRoot, "packages", "voice-protocol");
    await mkdir(join(protoDir, "dist"), { recursive: true });
    await writeFile(join(tree.repositoryRoot, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n  - host\n");
    await writeFile(join(protoDir, "package.json"), `${JSON.stringify({ name: "@example/proto", version: "0.0.0", exports: "./dist/index.js" })}\n`);
    await writeFile(join(protoDir, "dist", "index.js"), "export const v = 1;\n");
    await writeFile(
      join(tree.hostRoot, "package.json"),
      `${JSON.stringify({ name: "@gamebuddy/companion-host", dependencies: { typebox: "1.1.38", "@example/proto": "workspace:*" } })}\n`,
    );

    const first = await closureCacheIdentity({ hostRoot: tree.hostRoot, cacheRoot });
    assert.ok(
      first.inputs.some((input) => input.target === "packages/voice-protocol" && input.directory === true),
      `expected packages/voice-protocol directory input, got: ${JSON.stringify(first.inputs.map((i) => i.target))}`,
    );

    await writeFile(join(protoDir, "dist", "index.js"), "export const v = 2;\n");
    const second = await closureCacheIdentity({ hostRoot: tree.hostRoot, cacheRoot });
    assert.notEqual(second.key, first.key, "changing a workspace:* package file must invalidate the closure cache key");
  } finally {
    await tree.cleanup();
  }
});

test("a stored tree is served back while it verifies, and refused by name once it does not", async () => {
  const tree = await fixture();
  try {
    const cacheRoot = join(tree.root, "cache");
    const { key, cacheDir } = await closureCacheIdentity({ hostRoot: tree.hostRoot, cacheRoot });
    assert.equal(await readVerifiedClosureCache({ cacheDir, key }), null);

    await writeClosureCache({ cacheDir, key, deployedModules: tree.deployedModules });
    const reused = await readVerifiedClosureCache({ cacheDir, key });
    assert.equal(await readFile(join(reused, "typebox", "index.js"), "utf8"), "export {};\n");

    // Same three files, different content: present is not the claim.
    await writeFile(join(reused, "typebox", "index.js"), "export {  };\n");
    await assert.rejects(readVerifiedClosureCache({ cacheDir, key }), (error) => {
      assert.match(error.message, /^runtime_closure_cache_invalid:/u);
      assert.ok(error.message.includes(cacheDir), error.message);
      assert.match(error.message, /digests to [0-9a-f]{16} where the record says [0-9a-f]{16}/u);
      return true;
    });
  } finally {
    await tree.cleanup();
  }
});

test("a record that cannot be read is its own refusal, not a miss", async () => {
  const tree = await fixture();
  try {
    const cacheRoot = join(tree.root, "cache");
    const { key, cacheDir } = await closureCacheIdentity({ hostRoot: tree.hostRoot, cacheRoot });
    await writeClosureCache({ cacheDir, key, deployedModules: tree.deployedModules });
    await rm(join(cacheDir, "closure.json"));
    await assert.rejects(readVerifiedClosureCache({ cacheDir, key }),
      /^Error: runtime_closure_cache_invalid:.*\(no readable closure\.json\)$/u);
  } finally {
    await tree.cleanup();
  }
});

test("the key is the deploy's inputs: content, not the checkout it sits in", async () => {
  const first = await fixture();
  const second = await fixture();
  try {
    const before = (await closureCacheIdentity({ hostRoot: first.hostRoot, cacheRoot: join(first.root, "cache") })).key;
    // A second root with identical bytes is the same closure — which is what lets a
    // pinned worktree reuse the checkout that built the cache.
    assert.equal((await closureCacheIdentity({ hostRoot: second.hostRoot, cacheRoot: join(second.root, "cache") })).key, before);
    await writeFile(join(first.repositoryRoot, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n\n");
    assert.notEqual((await closureCacheIdentity({ hostRoot: first.hostRoot, cacheRoot: join(first.root, "cache") })).key, before);
    await writeFile(join(first.repositoryRoot, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    assert.equal((await closureCacheIdentity({ hostRoot: first.hostRoot, cacheRoot: join(first.root, "cache") })).key, before);
  } finally {
    await first.cleanup();
    await second.cleanup();
  }
});

test("a verified entry is staged without opening a scratch workspace", async () => {
  const tree = await fixture();
  try {
    const cacheRoot = join(tree.root, "cache");
    const { key, cacheDir } = await closureCacheIdentity({ hostRoot: tree.hostRoot, cacheRoot });
    await writeClosureCache({ cacheDir, key, deployedModules: tree.deployedModules });
    const stagingRoot = join(tree.root, "staging");
    const scratchRoot = join(tree.root, "scratch");
    await mkdir(stagingRoot, { recursive: true });
    const origins = await stageDeclaredRuntimeClosure({ hostRoot: tree.hostRoot, stagingRoot, scratchRoot,
      externalRuntimeClosure: { kind: "declared_external_runtime_closure", packages: ["typebox"] },
      testArtifact: TEST_ARTIFACT, cacheRoot });
    assert.equal(existsSync(scratchRoot), false, "a cache hit must not deploy");
    assert.deepEqual([...origins.keys()].sort(),
      ["node_modules/typebox/index.js", "node_modules/typebox/package.json", "package.json"]);
    assert.equal(await readFile(join(stagingRoot, "node_modules", "typebox", "index.js"), "utf8"), "export {};\n");
    assert.deepEqual(JSON.parse(await readFile(join(stagingRoot, "package.json"), "utf8")).dependencies, { typebox: "*" });
  } finally {
    await tree.cleanup();
  }
});

test("the cache keeps itself bounded without pruning a tree a build could be reading", async () => {
  const tree = await fixture();
  try {
    const cacheRoot = join(tree.root, "cache");
    const day = 24 * 60 * 60 * 1000;
    const keys = ["a", "b", "c", "d", "e"].map((letter) => letter.repeat(64));
    for (const [index, key] of keys.entries()) {
      await writeClosureCache({ cacheDir: join(cacheRoot, key), key, deployedModules: tree.deployedModules });
      const aged = new Date(Date.now() - (50 - index * 10) * day);
      await utimes(join(cacheRoot, key), aged, aged);
    }
    // One fresh entry: the newest three are kept, the three month-old trees beyond them go.
    const fresh = "f".repeat(64);
    await writeClosureCache({ cacheDir: join(cacheRoot, fresh), key: fresh, deployedModules: tree.deployedModules });
    assert.deepEqual((await readdir(cacheRoot)).sort(), [keys[3], keys[4], fresh]);

    // Inside the age floor nothing is removed, whatever the count: a build on this
    // machine may be adopting one of these right now.
    await rm(cacheRoot, { recursive: true, force: true });
    for (const digit of ["1", "2", "3", "4", "5"]) {
      const key = digit.repeat(64);
      await writeClosureCache({ cacheDir: join(cacheRoot, key), key, deployedModules: tree.deployedModules });
      const young = new Date(Date.now() - 60 * 60 * 1000);
      await utimes(join(cacheRoot, key), young, young);
    }
    assert.equal((await readdir(cacheRoot)).length, 5);
  } finally {
    await tree.cleanup();
  }
});

test("a cached tree that no longer carries a declared package is named as such", async () => {
  const tree = await fixture();
  try {
    const cacheRoot = join(tree.root, "cache");
    const { key, cacheDir } = await closureCacheIdentity({ hostRoot: tree.hostRoot, cacheRoot });
    await writeClosureCache({ cacheDir, key, deployedModules: tree.deployedModules });
    const stagingRoot = join(tree.root, "staging");
    await mkdir(stagingRoot, { recursive: true });
    await assert.rejects(stageDeclaredRuntimeClosure({ hostRoot: tree.hostRoot, stagingRoot,
      scratchRoot: join(tree.root, "scratch"), cacheRoot, testArtifact: TEST_ARTIFACT,
      externalRuntimeClosure: { kind: "declared_external_runtime_closure", packages: ["typebox", "unused"] } }),
    /^Error: closure_staging_declared_package_missing:unused$/u);
  } finally {
    await tree.cleanup();
  }
});

test("win32-x64 staging prunes every non-target onnxruntime-node binary and preserves x64 binaries and JS glue", async () => {
  const tree = await onnxFixture();
  try {
    const stagingRoot = join(tree.root, "staging-win32-x64");
    await mkdir(stagingRoot, { recursive: true });
    const origins = await stageDeclaredRuntimeClosure({
      hostRoot: tree.hostRoot,
      stagingRoot,
      scratchRoot: join(tree.root, "scratch"),
      externalRuntimeClosure: { kind: "declared_external_runtime_closure", packages: ["typebox"] },
      testArtifact: TEST_ARTIFACT,
      cacheRoot: tree.cacheRoot,
      targetPlatform: "win32",
      targetArch: "x64",
    });
    const keptOnnx = [...ONNX_WIN32_X64_BINARIES, ...ONNX_PRESERVED_GLUE];
    const expectedOrigins = [
      "package.json",
      "node_modules/typebox/index.js",
      "node_modules/typebox/package.json",
      ...keptOnnx.map((path) => `node_modules/${path}`),
    ].sort();
    assert.deepEqual([...origins.keys()].sort(), expectedOrigins);
    const stagedFiles = await regularFilesUnder(join(stagingRoot, "node_modules"));
    assert.deepEqual(stagedFiles, ["typebox/index.js", "typebox/package.json", ...keptOnnx].sort());
    for (const path of ONNX_PRUNED_BINARIES) {
      assert.equal(existsSync(join(stagingRoot, "node_modules", ...path.split("/"))), false, path);
    }
    for (const path of keptOnnx) {
      assert.equal(await readFile(join(stagingRoot, "node_modules", ...path.split("/")), "utf8"), `onnx-fixture:${path}\n`);
    }
    const cachedOnnx = (await regularFilesUnder(join(tree.cacheDir, "tree", "node_modules"))).filter((path) => path.startsWith("onnxruntime-"));
    const stagedOnnx = stagedFiles.filter((path) => path.startsWith("onnxruntime-"));
    assert.deepEqual(cachedOnnx, tree.all.filter((path) => path.startsWith("onnxruntime-")).sort());
    assert.deepEqual(stagedOnnx, keptOnnx.filter((path) => path.startsWith("onnxruntime-")).sort());
    const bytesOnDisk = async (root, paths) => (await Promise.all(paths.map(async (path) => (await readFile(join(root, ...path.split("/")))).length))).reduce((total, size) => total + size, 0);
    const cachedOnnxBytes = await bytesOnDisk(join(tree.cacheDir, "tree", "node_modules"), cachedOnnx);
    const stagedOnnxBytes = await bytesOnDisk(join(stagingRoot, "node_modules"), stagedOnnx);
    const expectedPrunedBytes = ONNX_PRUNED_BINARIES.reduce((total, path) => total + onnxFixtureBytes(path), 0);
    assert.equal(cachedOnnxBytes - stagedOnnxBytes, expectedPrunedBytes, "staging must remove exactly the non-win32-x64 binary bytes");
    // The shared cache tree is a build input for every platform and is never mutated by pruning.
    for (const path of ONNX_PRUNED_BINARIES) {
      assert.equal(await readFile(join(tree.cacheDir, "tree", "node_modules", ...path.split("/")), "utf8"), `onnx-fixture:${path}\n`);
    }
  } finally {
    await tree.cleanup();
  }
});

test("staging without a win32-x64 target preserves every onnxruntime binary for non-Windows development", async () => {
  const tree = await onnxFixture();
  try {
    const stagingRoot = join(tree.root, "staging-dev");
    await mkdir(stagingRoot, { recursive: true });
    await stageDeclaredRuntimeClosure({
      hostRoot: tree.hostRoot,
      stagingRoot,
      scratchRoot: join(tree.root, "scratch"),
      externalRuntimeClosure: { kind: "declared_external_runtime_closure", packages: ["typebox"] },
      testArtifact: TEST_ARTIFACT,
      cacheRoot: tree.cacheRoot,
    });
    const stagedFiles = await regularFilesUnder(join(stagingRoot, "node_modules"));
    const expected = ["typebox/index.js", "typebox/package.json", ...tree.all].sort();
    assert.deepEqual(stagedFiles, expected);
    for (const path of [...ONNX_WIN32_X64_BINARIES, ...ONNX_PRUNED_BINARIES, ...ONNX_PRESERVED_GLUE]) {
      assert.equal(await readFile(join(stagingRoot, "node_modules", ...path.split("/")), "utf8"), `onnx-fixture:${path}\n`);
    }
  } finally {
    await tree.cleanup();
  }
});

test("closure inputs include workspace:* packages under packages/* by full directory content", async () => {
  const tree = await fixture();
  try {
    const cacheRoot = join(tree.root, "cache");
    const protocolDir = join(tree.repositoryRoot, "packages", "voice-protocol", "dist");
    await mkdir(protocolDir, { recursive: true });
    await writeFile(
      join(tree.repositoryRoot, "packages", "voice-protocol", "package.json"),
      `${JSON.stringify({ name: "@gamebuddy/voice-protocol", version: "0.0.0", private: true })}\n`,
    );
    await writeFile(join(protocolDir, "index.js"), "export const v = 1;\n");
    await writeFile(
      join(tree.hostRoot, "package.json"),
      `${JSON.stringify({
        name: "@gamebuddy/companion-host",
        dependencies: { typebox: "1.1.38", "@gamebuddy/voice-protocol": "workspace:*" },
      })}\n`,
    );
    const first = await closureCacheIdentity({ hostRoot: tree.hostRoot, cacheRoot });
    await writeFile(join(protocolDir, "index.js"), "export const v = 2;\n");
    const second = await closureCacheIdentity({ hostRoot: tree.hostRoot, cacheRoot });
    assert.notEqual(second.key, first.key, "workspace:* dependency content must participate in closure key");
  } finally {
    await tree.cleanup();
  }
});
