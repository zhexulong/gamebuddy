import assert from "node:assert/strict";
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { EventEmitter } from "node:events";
import test from "node:test";

import { browserBuildEnvironment, browserBuildInvocation, buildProductionArtifact, retainEntrypointClosure, runBrowserBuild, verifyDeclaredMagicContextArtifact, writeBrowserViteConfig } from "./build-production-artifact.mjs";
import { createMagicContextArtifactManifest, describeMagicContextArtifactManifestDifference, neutraliseMagicContextArtifactContent } from "./magic-context-artifact-manifest.mjs";
import { assertApprovedProductionBundledRuntimeAvailable, assertCompleteProductionArtifact, resolveProductionEntry, verifyWindowsReparseInspectorPair } from "./production-artifact.mjs";

const hostRoot = fileURLToPath(new URL("..", import.meta.url));
const approvedRuntimeAvailable = (() => {
  try {
    assertApprovedProductionBundledRuntimeAvailable();
    return true;
  } catch (error) {
    if (error?.message === "verified_bundled_runtime_input_required") return false;
    throw error;
  }
})();
const browserCompositionSkip = !approvedRuntimeAvailable;

async function files(root, prefix = "") {
  const entries = await readdir(join(root, prefix), { withFileTypes: true });
  const result = [];
  for (const entry of entries) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) result.push(...await files(root, path));
    else if (entry.isFile()) result.push(path);
    else throw new Error(`unexpected_composition_entry:${path}`);
  }
  return result.sort();
}

async function outputFixture() {
  const root = await mkdtemp(join(tmpdir(), "gamebuddy-build-composition-"));
  return { root, dispose: async () => await rm(root, { recursive: true, force: true }) };
}

test("closure retains the fixed desktop bootstrap without adding it to product entryRoots", async () => {
  const fixture = await outputFixture();
  const emittedRoot = join(fixture.root, "emitted");
  const closureRoot = join(fixture.root, "closure");
  try {
    await mkdir(emittedRoot);
    await writeFile(join(emittedRoot, "main.js"), "export {};\n", "utf8");
    await writeFile(join(emittedRoot, "desktop-host-entry.internal.js"), "export {};\n", "utf8");

    await retainEntrypointClosure({
      emittedRoot,
      closureRoot,
      entryRoots: ["main.js", "desktop-host-entry.internal.js"],
    });

    assert.equal(await readFile(join(closureRoot, "desktop-host-entry.internal.js"), "utf8"), "export {};\n");
    const { entryRoots } = JSON.parse(await readFile(join(hostRoot, "production-artifact.config.json"), "utf8"));
    assert.equal(entryRoots.includes("desktop-host-entry.internal.js"), false);
  } finally {
    await fixture.dispose();
  }
});

test("generated browser Vite config uses only canonical relative static ESM imports", async () => {
  const stagingRoot = join(hostRoot, `.dist-production-emitted-${"a".repeat(32)}`);
  const adapter = join(stagingRoot, "windows-reparse-inspector", "index.js");
  try {
    await mkdir(join(stagingRoot, "windows-reparse-inspector"), { recursive: true });
    await writeFile(adapter, "export const BUILD_ARTIFACT_REPARSE_INSPECTION = Object.freeze({ create: async () => Object.freeze({}), assertNoReparse: async () => {} });\n", "utf8");
    const configPath = await writeBrowserViteConfig({ stagingRoot });
    const config = await readFile(configPath, "utf8");
    assert.match(config, /^import \* as reparseInspectorAdapter from "\.\/windows-reparse-inspector\/index\.js";/m);
    assert.match(config, /^import \{ createDialogueWebViteConfig \} from "\.\.\/.*dialogue-web\/vite\.config\.ts";/m);
    assert.match(config, /createDialogueWebViteConfig\(\{ schemaVersion: 1, kind: "gamebuddy\.windows_reparse_inspector\.v1", adapter: reparseInspectorAdapter \}\)/);
    assert.doesNotMatch(config, /file:|pathToFileURL|import\s*\(|adapterModuleUrl|\.dist-production-emitted|dist-test/i);
  } finally {
    await rm(stagingRoot, { recursive: true, force: true });
  }
});

test("browser build invokes canonical repository Vite through this Node executable without PATH", async () => {
  const stagingRoot = join(hostRoot, "..", "dialogue-web", ".build-staging", "a".repeat(32));
  const configPath = resolve(hostRoot, ".dist-production-emitted-test", "dialogue-web.vite.config.mjs");
  const invocation = await browserBuildInvocation({ stagingRoot, configPath });
  assert.equal(invocation.command, process.execPath);
  assert.equal(invocation.args[0], await realpath(resolve(hostRoot, "..", "dialogue-web", "node_modules", "vite", "bin", "vite.js")));
  assert.doesNotMatch(invocation.args.slice(1).join(" "), /pnpm|cmd\.exe|vite\.CMD/i);
  assert.deepEqual(Object.keys(browserBuildEnvironment({ PATH: "/hostile", Path: "/hostile2", TEMP: "tmp" })).sort(), ["LANG", "LC_ALL", "TEMP"]);
});

test("Windows browser timeout awaits exact taskkill success and rejects taskkill failure", async () => {
  const invocation = { command: process.execPath, args: [], cwd: hostRoot };
  for (const taskkillExit of [0, 1]) {
    const calls = [];
    const primary = Object.assign(new EventEmitter(), { pid: 4242, stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => assert.fail("Windows must not use child.kill") });
    const killer = new EventEmitter();
    const spawnProcess = (command, args, options) => {
      calls.push({ command, args, options });
      if (calls.length === 1) return primary;
      setTimeout(() => killer.emit("close", taskkillExit, null), 10);
      return killer;
    };
    const result = runBrowserBuild(invocation, {
      platform: "win32", timeoutMs: 1, spawnProcess,
      resolveTaskkill: async () => "C:\\Windows\\System32\\taskkill.exe",
    });
    setTimeout(() => primary.emit("close", null, "SIGTERM"), 3);
    if (taskkillExit === 0) await assert.rejects(result, /browser_build_timeout/);
    else await assert.rejects(result, /browser_build_taskkill_failed/);
    assert.deepEqual({ command: calls[1].command, args: calls[1].args }, { command: "C:\\Windows\\System32\\taskkill.exe", args: ["/PID", "4242", "/T", "/F"] });
    assert.equal(calls[0].options.windowsVerbatimArguments, undefined);
  }
});

test("non-Windows builder fails closed before browser composition or publication while approved runtime acquisition is unavailable", async (t) => {
  if (process.platform === "win32") {
    t.skip("not measured in CI: this case pins the builder's non-Windows branch, and every job in ci.yml runs windows-latest, so only a Linux or macOS developer machine measures it.");
    return;
  }
  const fixture = await outputFixture();
  let browserBuildRequested = false;
  let compositionVerified = false;
  try {
    await assert.rejects(
      buildProductionArtifact({
        outputRoot: fixture.root,
        onBrowserBuildInvocation: () => { browserBuildRequested = true; },
        onCompositionVerified: () => { compositionVerified = true; },
      }),
      /verified_bundled_runtime_input_required/,
    );
    assert.equal(browserBuildRequested, false);
    assert.equal(compositionVerified, false);
    await assert.rejects(lstat(join(fixture.root, "current.json")), { code: "ENOENT" });
  } finally {
    await fixture.dispose();
  }
});

test("builder composes one verified private browser subtree into the published Host generation", async (t) => {
  if (browserCompositionSkip) {
    t.skip("the approved bundled runtime is absent from this checkout (verified_bundled_runtime_input_required), so no generation can be composed: only the protected release build supplies that runtime.");
    return;
  }
  const fixture = await outputFixture();
  let observed;
  let requestedBrowserStagingRoot;
  try {
    const published = await buildProductionArtifact({
      outputRoot: fixture.root,
      onBrowserBuildInvocation: ({ stagingRoot, invocation }) => {
        requestedBrowserStagingRoot = stagingRoot;
        assert.match(relative(join(hostRoot, "..", "dialogue-web", ".build-staging"), stagingRoot), /^[a-f0-9]{32}$/);
        assert.equal(invocation.cwd, join(hostRoot, "..", "dialogue-web"));
        assert.match(invocation.args.join(" "), /--config/);
        assert.doesNotMatch(invocation.args.join(" "), /(?:^|[\\/])(?:\.dist-production-emitted|dist|dist-test)(?:[\\/ ]|$)/i);
      },
      onCompositionVerified: async (value) => {
        const manifest = JSON.parse(await readFile(join(value.browserRoot, "tavern-browser-artifact-manifest.json"), "utf8"));
        observed = { files: await files(value.browserRoot), manifest };
      },
    });
    const copiedManifest = observed.manifest;
    assert.deepEqual(copiedManifest, {
      schemaVersion: 1,
      browserContract: "tavern_browser_api/v1",
      profileId: "gamebuddy.tavern.browser.v1",
      entryHtml: "index.html",
      assets: copiedManifest.assets,
    });
    assert.deepEqual(observed.files, ["index.html", "tavern-browser-artifact-manifest.json", ...copiedManifest.assets.map((asset) => asset.path)].sort());
    assert.equal(observed.files.some((path) => /WindowsReparseInspector|windows-reparse-inspector/i.test(path)), false, "browser tree must not serve native helper provenance");
    assert.ok(copiedManifest.assets.length > 0);
    const complete = await assertCompleteProductionArtifact({ hostRoot, outputRoot: fixture.root });
    const browserEntries = complete.entries.filter((entry) => entry.path.startsWith("browser/"));
    assert.deepEqual(browserEntries.map((entry) => entry.path), observed.files.map((path) => `browser/tavern/v1/${path}`));
    assert.equal(published.generation, complete.generation);
    for (const path of ["tavern/p4-durable-turn-acceptance.js", "tavern/p4-durable-turn-acceptance.internal.js"])
      assert.ok(complete.entries.some((entry) => entry.path === path), `${path} must be retained as a verified P4 composition module`);
    assert.ok(
      complete.entries.some((entry) => entry.path === "desktop-host-entry.internal.js"),
      "the fixed desktop runtime bootstrap must remain in the normal artifact closure without becoming an entryRoot",
    );
    await assert.rejects(
      resolveProductionEntry({ hostRoot, outputRoot: fixture.root, entry: "tavern/p4-durable-turn-acceptance.js" }),
      /production_entry_not_configured/,
    );
    assert.ok(requestedBrowserStagingRoot);
  } finally {
    await fixture.dispose();
  }
});

async function assertRejectedBrowserComposition(mutate, expectedError) {
  const fixture = await outputFixture();
  try {
    await buildProductionArtifact({ outputRoot: fixture.root });
    const before = await assertCompleteProductionArtifact({ hostRoot, outputRoot: fixture.root });
    await assert.rejects(buildProductionArtifact({ outputRoot: fixture.root, afterBrowserBuild: mutate }), expectedError);
    const after = await assertCompleteProductionArtifact({ hostRoot, outputRoot: fixture.root });
    assert.equal(after.generation, before.generation);
  } finally {
    await fixture.dispose();
  }
}

test("browser composition rejects wrong manifest identity", async (t) => {
  if (browserCompositionSkip) {
    t.skip("the approved bundled runtime is absent from this checkout (verified_bundled_runtime_input_required), so no generation can be composed: only the protected release build supplies that runtime.");
    return;
  }
  await assertRejectedBrowserComposition(async (browserStagingRoot) => {
    const path = join(browserStagingRoot, "tavern-browser-artifact-manifest.json");
    const manifest = JSON.parse(await readFile(path, "utf8"));
    manifest.profileId = "attacker.browser.v1";
    await writeFile(path, JSON.stringify(manifest), "utf8");
  }, /invalid identity|invalid_declared_browser_artifact/);
});

test("browser composition rejects stale manifest hashes", async (t) => {
  if (browserCompositionSkip) {
    t.skip("the approved bundled runtime is absent from this checkout (verified_bundled_runtime_input_required), so no generation can be composed: only the protected release build supplies that runtime.");
    return;
  }
  await assertRejectedBrowserComposition(async (browserStagingRoot) => {
    const manifest = JSON.parse(await readFile(join(browserStagingRoot, "tavern-browser-artifact-manifest.json"), "utf8"));
    await writeFile(join(browserStagingRoot, manifest.assets[0].path), "stale", "utf8");
  }, /does not match its manifest/);
});

test("browser composition rejects extra browser files", async (t) => {
  if (browserCompositionSkip) {
    t.skip("the approved bundled runtime is absent from this checkout (verified_bundled_runtime_input_required), so no generation can be composed: only the protected release build supplies that runtime.");
    return;
  }
  await assertRejectedBrowserComposition(async (browserStagingRoot) =>
    await writeFile(join(browserStagingRoot, "assets", "extra-abcdef12.js.map"), "{}", "utf8"),
  /source maps|unexpected file|invalid_tavern_static_artifact/);
});

test("browser composition rejects reparse/link staging entries", async (t) => {
  if (browserCompositionSkip) {
    t.skip("the approved bundled runtime is absent from this checkout (verified_bundled_runtime_input_required), so no generation can be composed: only the protected release build supplies that runtime.");
    return;
  }
  const probe = await mkdtemp(join(tmpdir(), "gamebuddy-link-probe-"));
  try {
    const target = join(probe, "target");
    await writeFile(target, "probe", "utf8");
    try {
      await symlink(target, join(probe, "link"), "file");
    } catch (error) {
      if (process.platform === "win32" && ["EPERM", "EACCES", "ENOTSUP"].includes(error?.code)) {
        t.skip(`Windows link fixture unavailable: ${error.code}`);
        return;
      }
      throw error;
    }
  } finally {
    await rm(probe, { recursive: true, force: true });
  }
  await assertRejectedBrowserComposition(async (browserStagingRoot) => {
    const manifest = JSON.parse(await readFile(join(browserStagingRoot, "tavern-browser-artifact-manifest.json"), "utf8"));
    const asset = join(browserStagingRoot, manifest.assets[0].path);
    await unlink(asset);
    await symlink(join(browserStagingRoot, manifest.assets[1].path), asset, "file");
  }, /symlink|reparse|non-regular/);
});

test("browser composition failure leaves the existing published generation untouched", async (t) => {
  if (browserCompositionSkip) {
    t.skip("the approved bundled runtime is absent from this checkout (verified_bundled_runtime_input_required), so no generation can be composed: only the protected release build supplies that runtime.");
    return;
  }
  const fixture = await outputFixture();
  try {
    await buildProductionArtifact({ outputRoot: fixture.root });
    const before = await assertCompleteProductionArtifact({ hostRoot, outputRoot: fixture.root });
    await assert.rejects(
      buildProductionArtifact({
        outputRoot: fixture.root,
        afterBrowserBuild: async (browserStagingRoot) =>
          await writeFile(join(browserStagingRoot, "assets", "extra-abcdef12.js.map"), "{}", "utf8"),
      }),
      /source maps|unexpected file|invalid_tavern_static_artifact/,
    );
    const after = await assertCompleteProductionArtifact({ hostRoot, outputRoot: fixture.root });
    assert.equal(after.generation, before.generation);
    assert.equal(relative(after.artifactRoot, before.artifactRoot), "");
  } finally {
    await fixture.dispose();
  }
});

test("Windows helper pair verifier fails closed for missing or invalid helper/manifest", async () => {
  const root = await mkdtemp(join(tmpdir(), "gamebuddy-missing-reparse-pair-"));
  const descriptor = {
    kind: "verified_windows_reparse_inspector",
    destination: "win-x64",
    helper: "GameBuddy.WindowsReparseInspector.exe",
    manifest: "windows-reparse-inspector.manifest.json",
    probeEvidence: "windows-reparse-inspector.probe-evidence.json",
  };
  try {
    await assert.rejects(verifyWindowsReparseInspectorPair({ root, descriptor }), /windows_reparse_inspector_pair_invalid/);
    const pairRoot = join(root, descriptor.destination);
    await mkdir(pairRoot);
    await writeFile(join(pairRoot, descriptor.helper), "not the fixed helper", "utf8");
    await writeFile(join(pairRoot, descriptor.manifest), "not a canonical manifest\n", "utf8");
    await assert.rejects(verifyWindowsReparseInspectorPair({ root, descriptor }), /windows_reparse_inspector_pair_invalid/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Windows composition fails closed before any publication while approved runtime acquisition is unavailable", async (t) => {
  if (process.platform !== "win32") {
    t.skip("not measured on a POSIX host: this case pins the Windows branch of the builder's refusal before publication, whose non-Windows twin is the case skipped on Windows beside it; CI's windows-latest `pnpm test` job is where it runs.");
    return;
  }
  const fixture = await outputFixture();
  try {
    await assert.rejects(
      buildProductionArtifact({ outputRoot: fixture.root }),
      /verified_bundled_runtime_input_required/,
    );
    await assert.rejects(lstat(join(fixture.root, "current.json")), { code: "ENOENT" });
  } finally {
    await fixture.dispose();
  }
});

test("non-Windows browser composition failure cannot create a current pointer while runtime acquisition is unavailable", async (t) => {
  if (process.platform === "win32") {
    t.skip("not measured in CI: this case pins the builder's non-Windows branch, and every job in ci.yml runs windows-latest, so only a Linux or macOS developer machine measures it.");
    return;
  }
  const fixture = await outputFixture();
  let browserHookCalled = false;
  try {
    await assert.rejects(
      buildProductionArtifact({
        outputRoot: fixture.root,
        afterBrowserBuild: () => { browserHookCalled = true; },
      }),
      /verified_bundled_runtime_input_required/,
    );
    assert.equal(browserHookCalled, false);
    await assert.rejects(lstat(join(fixture.root, "current.json")), { code: "ENOENT" });
  } finally {
    await fixture.dispose();
  }
});

test("declared Magic Context package matches the built output by content manifest", async () => {
  const verified = await verifyDeclaredMagicContextArtifact();
  assert.equal(verified.entry, join(verified.packageRoot, "dist", "index.js"));
  assert.match(verified.sha256, /^[a-f0-9]{64}$/);
  assert.equal(verified.package, "@cortexkit/pi-magic-context");
  assert.equal(verified.manifest.schema, "gamebuddy-magic-context-artifact-manifest/v1");
  assert.ok(verified.manifest.entries.some((entry) => entry.path === "index.js" && entry.size > 0));
  for (const entry of verified.manifest.entries) assert.match(entry.sha256, /^[a-f0-9]{64}$/);
  const built = await createMagicContextArtifactManifest(verified.sourceRoot);
  assert.equal(built.digest, verified.manifest.digest, "the shipped dist tree must be the built dist tree");
});

test("Magic Context content manifest neutralises the build machine's absolute path declarations", async () => {
  const fixture = await outputFixture();
  const machineDeclarations = [
    String.raw`C:\bun\node_modules\.bun\quickjs-singlefile-cjs-release-asyncify@0.32.0\node_modules\quickjs\dist\index.js`,
    "/home/ci/node_modules/.bun/quickjs/dist/index.js",
  ];
  try {
    const manifests = [];
    for (const [index, declaration] of machineDeclarations.entries()) {
      const root = join(fixture.root, `machine-${index}`);
      await mkdir(root, { recursive: true });
      await writeFile(
        join(root, "index.js"),
        `var __dirname = ${JSON.stringify(declaration)}, __filename = ${JSON.stringify(declaration)};\nexport const stable = 1;\n`,
        "utf8",
      );
      manifests.push(await createMagicContextArtifactManifest(root));
    }
    assert.equal(manifests[0].digest, manifests[1].digest);
    assert.equal(describeMagicContextArtifactManifestDifference(manifests[0], manifests[1]), "equivalent");
    assert.equal(
      neutraliseMagicContextArtifactContent('var __dirname = "D:\\repo\\node_modules\\.bun\\x";'),
      'var __dirname = "<neutralised-absolute-path>";',
    );
  } finally {
    await fixture.dispose();
  }
});

test("Magic Context content manifest names missing, extra, and altered payload files", async () => {
  const fixture = await outputFixture();
  const builtRoot = join(fixture.root, "built");
  const shippedRoot = join(fixture.root, "shipped");
  try {
    for (const root of [builtRoot, shippedRoot]) {
      await mkdir(root, { recursive: true });
      await writeFile(join(root, "index.js"), "export const stable = 1;\n", "utf8");
    }
    const manifestOf = (root) => createMagicContextArtifactManifest(root);
    assert.equal(describeMagicContextArtifactManifestDifference(await manifestOf(shippedRoot), await manifestOf(builtRoot)), "equivalent");

    await writeFile(join(shippedRoot, "extra.js"), "export const extra = 1;\n", "utf8");
    assert.match(describeMagicContextArtifactManifestDifference(await manifestOf(shippedRoot), await manifestOf(builtRoot)), /^unexpected-file:extra\.js$/);
    await rm(join(shippedRoot, "extra.js"));

    await writeFile(join(builtRoot, "chunk.js"), "export const chunk = 1;\n", "utf8");
    assert.match(describeMagicContextArtifactManifestDifference(await manifestOf(shippedRoot), await manifestOf(builtRoot)), /^missing-file:chunk\.js$/);
    await rm(join(builtRoot, "chunk.js"));

    await writeFile(join(shippedRoot, "index.js"), "export const stable = 2;\n", "utf8");
    assert.match(describeMagicContextArtifactManifestDifference(await manifestOf(shippedRoot), await manifestOf(builtRoot)), /^changed-file:index\.js:/);

    await writeFile(join(shippedRoot, "index.js"), "export const stable = 111;\n", "utf8");
    assert.match(describeMagicContextArtifactManifestDifference(await manifestOf(shippedRoot), await manifestOf(builtRoot)), /^changed-file:index\.js:/);
  } finally {
    await fixture.dispose();
  }
});

test("declared Magic Context verification refuses a shipped payload the build did not produce", async () => {
  const fixture = await outputFixture();
  try {
    await writeFile(join(fixture.root, "index.js"), "export const stale = true;\n", "utf8");
    await assert.rejects(
      verifyDeclaredMagicContextArtifact({ sourceEntry: join(fixture.root, "index.js") }),
      /magic_context_declared_package_artifact_stale:unexpected-file:/,
    );
    await assert.rejects(
      verifyDeclaredMagicContextArtifact({ sourceEntry: join(fixture.root, "absent.js") }),
      /magic_context_declared_package_artifact_missing/,
    );
  } finally {
    await fixture.dispose();
  }
});

test("declared Magic Context verification detects a one-byte mutation of the built payload", async () => {
  const fixture = await outputFixture();
  const mirrorRoot = join(fixture.root, "dist");
  try {
    const verified = await verifyDeclaredMagicContextArtifact();
    await cp(verified.sourceRoot, mirrorRoot, { recursive: true });
    const entry = join(mirrorRoot, "index.js");
    const mutated = Buffer.from(await readFile(entry));
    mutated[mutated.length >> 1] ^= 0x01;
    await writeFile(entry, mutated);
    await assert.rejects(
      verifyDeclaredMagicContextArtifact({ sourceEntry: entry }),
      /magic_context_declared_package_artifact_stale:changed-file:index\.js:/,
    );
  } finally {
    await fixture.dispose();
  }
});
