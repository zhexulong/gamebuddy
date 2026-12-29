import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { pathToFileURL } from "node:url";

import { GAME_ADAPTER_CAPABILITIES } from "../game-adapter-contract/contract.js";
import { optionalGameExtensionHostBinding } from "../extension-host.js";
import {
  discoverInstalledExtensions,
  loadInstalledExtensionBindings,
  loadInstalledExtensionBindingsFromRoots,
  MAX_EXTENSION_SCAN_ENTRIES,
  MAX_REJECTED_EXTENSIONS,
} from "../extension-loader.js";
import { EXTENSION_MANIFEST_MAX_BYTES, EXTENSION_MANIFEST_SCHEMA } from "../extension-manifest.js";

type ManifestOverrides = Readonly<Record<string, unknown>>;

function manifest(directoryName: string, overrides: ManifestOverrides = {}) {
  return {
    schema: EXTENSION_MANIFEST_SCHEMA,
    adapterId: directoryName,
    displayName: "Dialogue Only",
    version: "1.2.3",
    adapterProtocolVersion: 1,
    entrypoint: "index.js",
    capabilities: ["session", "observation", "speech"],
    minHostVersion: "0.1.0",
    ...overrides,
  };
}

function writeExtension(
  root: string,
  directoryName: string,
  document: unknown,
  files: Readonly<Record<string, string>> = { "index.js": "export const loaded = false;\n" },
): string {
  const extensionDir = join(root, directoryName);
  mkdirSync(extensionDir, { recursive: true });
  writeFileSync(
    join(extensionDir, "manifest.json"),
    typeof document === "string" ? document : JSON.stringify(document),
  );
  for (const [relativePath, contents] of Object.entries(files)) {
    const target = join(extensionDir, ...relativePath.split("/"));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, contents);
  }
  return extensionDir;
}

async function withTempRoot(run: (base: string, root: string) => Promise<void>): Promise<void> {
  const base = mkdtempSync(join(tmpdir(), "gamebuddy-extensions-"));
  try {
    await run(base, join(base, "extensions"));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

test("discovers a valid dialogue-only extension disabled with derived permissions", async () => {
  await withTempRoot(async (_base, root) => {
    mkdirSync(root, { recursive: true });
    writeExtension(root, "dialogue-only", manifest("dialogue-only"));
    const result = await discoverInstalledExtensions(root);
    assert.equal(result.rejected.length, 0);
    assert.equal(result.discovered.length, 1);
    const [extension] = result.discovered;
    assert.ok(extension);
    assert.equal(extension.adapterId, "dialogue-only");
    assert.equal(extension.enabled, false);
    assert.deepEqual(extension.capabilities, ["session", "observation", "speech"]);
    assert.deepEqual(extension.permissionSummary, {
      install: false,
      session: true,
      action: false,
      observation: true,
      speech: true,
      settings: false,
      presentation: false,
    });
    assert.ok(Object.isFrozen(result));
    assert.ok(Object.isFrozen(result.discovered));
    assert.ok(Object.isFrozen(result.rejected));
    assert.ok(Object.isFrozen(extension));
    assert.ok(Object.isFrozen(extension.capabilities));
    assert.ok(Object.isFrozen(extension.permissionSummary));
  });
});

test("discovers a full extension with every adapter capability permitted", async () => {
  await withTempRoot(async (_base, root) => {
    mkdirSync(root, { recursive: true });
    const capabilities = [...GAME_ADAPTER_CAPABILITIES];
    writeExtension(root, "full-extension", manifest("full-extension", { capabilities }));
    const result = await discoverInstalledExtensions(root);
    assert.equal(result.rejected.length, 0);
    const [extension] = result.discovered;
    assert.ok(extension);
    assert.equal(extension.enabled, false);
    assert.deepEqual(extension.capabilities, capabilities);
    assert.ok(extension.capabilities.includes("action"));
    assert.ok(extension.capabilities.includes("settings"));
    for (const capability of GAME_ADAPTER_CAPABILITIES) {
      assert.equal(extension.permissionSummary[capability], true, capability);
    }
  });
});

test("missing extensions root returns empty discovered and rejected", async () => {
  await withTempRoot(async (_base, root) => {
    const result = await discoverInstalledExtensions(root);
    assert.deepEqual(result, { discovered: [], rejected: [] });
    assert.ok(Object.isFrozen(result));
    assert.ok(Object.isFrozen(result.discovered));
    assert.ok(Object.isFrozen(result.rejected));
  });
});

test("rejects adapterId mismatch without crashing sibling discovery", async () => {
  await withTempRoot(async (_base, root) => {
    mkdirSync(root, { recursive: true });
    writeExtension(root, "sibling", manifest("sibling"));
    writeExtension(root, "wrong-directory", manifest("wrong-directory", { adapterId: "another-extension" }));
    const result = await discoverInstalledExtensions(root);
    assert.deepEqual(
      result.discovered.map((extension) => extension.adapterId),
      ["sibling"],
    );
    assert.deepEqual(result.rejected, [
      { directoryName: "wrong-directory", code: "extension_id_mismatch", field: "adapterId" },
    ]);
  });
});

test("rejects unsafe entrypoint paths without crashing sibling discovery", async () => {
  await withTempRoot(async (_base, root) => {
    mkdirSync(root, { recursive: true });
    writeExtension(root, "sibling", manifest("sibling"));
    const unsafe = ["../outside.js", "..\\outside.js", "/absolute.js", "C:\\escape.js", "nested/../../escape.js"];
    for (const [index, entrypoint] of unsafe.entries()) {
      const directoryName = `unsafe-path-${index}`;
      writeExtension(root, directoryName, manifest(directoryName, { entrypoint }));
    }
    const result = await discoverInstalledExtensions(root);
    assert.deepEqual(
      result.discovered.map((extension) => extension.adapterId),
      ["sibling"],
    );
    assert.equal(result.rejected.length, unsafe.length);
    for (const rejected of result.rejected) {
      assert.equal(rejected.code, "extension_path_unsafe", rejected.directoryName);
      assert.equal(rejected.field, "entrypoint", rejected.directoryName);
    }
  });
});

test("rejects a junctioned extension directory as a reparse point while discovering a sibling", async () => {
  await withTempRoot(async (base, root) => {
    mkdirSync(root, { recursive: true });
    writeExtension(root, "sibling", manifest("sibling"));
    const target = join(base, "linked-target");
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, "manifest.json"), JSON.stringify(manifest("linked")));
    writeFileSync(join(target, "index.js"), "export const loaded = false;\n");
    symlinkSync(target, join(root, "linked"), process.platform === "win32" ? "junction" : "dir");
    const result = await discoverInstalledExtensions(root);
    assert.deepEqual(
      result.discovered.map((extension) => extension.adapterId),
      ["sibling"],
    );
    assert.deepEqual(result.rejected, [{ directoryName: "linked", code: "extension_path_unsafe" }]);
  });
});

test("rejects oversize manifests at the byte ceiling boundary", async () => {
  await withTempRoot(async (_base, root) => {
    mkdirSync(root, { recursive: true });
    const atLimitDocument = JSON.stringify(manifest("at-limit"));
    const atLimitPadding = EXTENSION_MANIFEST_MAX_BYTES - Buffer.byteLength(atLimitDocument, "utf8");
    assert.ok(atLimitPadding > 0);
    writeExtension(root, "at-limit", `${atLimitDocument}${" ".repeat(atLimitPadding)}`);
    const overLimitDocument = JSON.stringify(manifest("over-limit"));
    const overLimitPadding = EXTENSION_MANIFEST_MAX_BYTES - Buffer.byteLength(overLimitDocument, "utf8") + 1;
    writeExtension(root, "over-limit", `${overLimitDocument}${" ".repeat(overLimitPadding)}`);
    const result = await discoverInstalledExtensions(root);
    assert.deepEqual(
      result.discovered.map((extension) => extension.adapterId),
      ["at-limit"],
    );
    assert.deepEqual(result.rejected, [{ directoryName: "over-limit", code: "extension_manifest_too_large" }]);
  });
});

test("rejects unknown extra keys, duplicate JSON keys, and unsafe value types", async () => {
  await withTempRoot(async (_base, root) => {
    mkdirSync(root, { recursive: true });
    writeExtension(root, "sibling", manifest("sibling"));
    writeExtension(root, "extra-key", manifest("extra-key", { permissions: ["all"] }));
    const duplicateKey = [
      "{",
      '"schema":"gamebuddy-extension-manifest/v1",',
      '"adapterId":"duplicate-key",',
      '"displayName":"Duplicate",',
      '"version":"1.0.0",',
      '"version":"1.0.1",',
      '"adapterProtocolVersion":1,',
      '"entrypoint":"index.js",',
      '"capabilities":["speech"],',
      '"minHostVersion":"0.1.0"',
      "}",
    ].join("");
    writeExtension(root, "duplicate-key", duplicateKey);
    writeExtension(root, "unsafe-type", manifest("unsafe-type", { displayName: 42 }));
    const result = await discoverInstalledExtensions(root);
    assert.deepEqual(
      result.discovered.map((extension) => extension.adapterId),
      ["sibling"],
    );
    assert.deepEqual(result.rejected, [
      { directoryName: "duplicate-key", code: "extension_manifest_invalid" },
      { directoryName: "extra-key", code: "extension_manifest_invalid" },
      { directoryName: "unsafe-type", code: "extension_manifest_invalid", field: "displayName" },
    ]);
  });
});

test("rejects non-HTTPS homepages while accepting an HTTPS sibling", async () => {
  await withTempRoot(async (_base, root) => {
    mkdirSync(root, { recursive: true });
    writeExtension(root, "secure-home", manifest("secure-home", { homepage: "https://example.com/extension" }));
    writeExtension(root, "insecure-home", manifest("insecure-home", { homepage: "http://example.com/extension" }));
    writeExtension(root, "invalid-home", manifest("invalid-home", { homepage: "not a url" }));
    const result = await discoverInstalledExtensions(root);
    assert.deepEqual(
      result.discovered.map((extension) => extension.adapterId),
      ["secure-home"],
    );
    assert.equal(result.discovered[0]?.homepage, "https://example.com/extension");
    assert.deepEqual(result.rejected, [
      { directoryName: "insecure-home", code: "extension_manifest_invalid", field: "homepage" },
      { directoryName: "invalid-home", code: "extension_manifest_invalid", field: "homepage" },
    ]);
  });
});

test("rejects Unicode format and bidi controls in metadata fields", async () => {
  await withTempRoot(async (_base, root) => {
    mkdirSync(root, { recursive: true });
    writeExtension(root, "sibling", manifest("sibling"));
    const fields = ["displayName", "version", "author", "license", "homepage"] as const;
    const forbiddenCharacters = ["\u202E", "\u200B"] as const;
    const cases: Array<{ directoryName: string; field: (typeof fields)[number] }> = [];
    for (const field of fields) {
      for (const [index, character] of forbiddenCharacters.entries()) {
        const directoryName = `format-${field.toLowerCase()}-${index}`;
        const value = field === "homepage" ? `https://example.com/extension${character}` : `Safe${character}Value`;
        writeExtension(root, directoryName, manifest(directoryName, { [field]: value }));
        cases.push({ directoryName, field });
      }
    }
    const result = await discoverInstalledExtensions(root);
    assert.deepEqual(
      result.discovered.map((extension) => extension.adapterId),
      ["sibling"],
    );
    assert.deepEqual(
      result.rejected,
      cases
        .map((entry) => ({
          directoryName: entry.directoryName,
          code: "extension_manifest_invalid",
          field: entry.field,
        }))
        .sort((left, right) =>
          left.directoryName < right.directoryName ? -1 : left.directoryName > right.directoryName ? 1 : 0,
        ),
    );
  });
});

test("rejects missing and non-regular entrypoints while discovering a sibling", async () => {
  await withTempRoot(async (_base, root) => {
    mkdirSync(root, { recursive: true });
    writeExtension(root, "sibling", manifest("sibling"));
    writeExtension(root, "missing-entry", manifest("missing-entry", { entrypoint: "dist/index.js" }));
    const directoryEntry = writeExtension(root, "directory-entry", manifest("directory-entry", { entrypoint: "dist" }));
    mkdirSync(join(directoryEntry, "dist"), { recursive: true });
    const result = await discoverInstalledExtensions(root);
    assert.deepEqual(
      result.discovered.map((extension) => extension.adapterId),
      ["sibling"],
    );
    assert.deepEqual(result.rejected, [
      { directoryName: "directory-entry", code: "extension_entrypoint_not_regular_file", field: "entrypoint" },
      { directoryName: "missing-entry", code: "extension_entrypoint_missing", field: "entrypoint" },
    ]);
  });
});

test("rejects malformed and missing manifests while discovering a sibling", async () => {
  await withTempRoot(async (_base, root) => {
    mkdirSync(root, { recursive: true });
    writeExtension(root, "sibling", manifest("sibling"));
    writeExtension(root, "malformed", "{ not valid json");
    mkdirSync(join(root, "missing-manifest"), { recursive: true });
    const result = await discoverInstalledExtensions(root);
    assert.deepEqual(
      result.discovered.map((extension) => extension.adapterId),
      ["sibling"],
    );
    assert.deepEqual(result.rejected, [
      { directoryName: "malformed", code: "extension_manifest_invalid" },
      { directoryName: "missing-manifest", code: "extension_manifest_missing" },
    ]);
  });
});

test("rejects duplicate adapterId conflicts while discovering remaining siblings", async () => {
  await withTempRoot(async (_base, root) => {
    mkdirSync(root, { recursive: true });
    writeExtension(root, "alpha", manifest("alpha"));
    writeExtension(root, "beta", manifest("beta", { adapterId: "alpha" }));
    writeExtension(root, "gamma", manifest("gamma"));
    const result = await discoverInstalledExtensions(root);
    assert.deepEqual(
      result.discovered.map((extension) => extension.adapterId),
      ["alpha", "gamma"],
    );
    assert.deepEqual(result.rejected, [{ directoryName: "beta", code: "extension_id_conflict", field: "adapterId" }]);
  });
});

test("rejects unknown, duplicated, and empty capability sets", async () => {
  await withTempRoot(async (_base, root) => {
    mkdirSync(root, { recursive: true });
    writeExtension(root, "sibling", manifest("sibling"));
    writeExtension(root, "unknown-capability", manifest("unknown-capability", { capabilities: ["teleport"] }));
    writeExtension(
      root,
      "duplicate-capability",
      manifest("duplicate-capability", { capabilities: ["speech", "speech"] }),
    );
    writeExtension(root, "empty-capabilities", manifest("empty-capabilities", { capabilities: [] }));
    const result = await discoverInstalledExtensions(root);
    assert.deepEqual(
      result.discovered.map((extension) => extension.adapterId),
      ["sibling"],
    );
    assert.deepEqual(result.rejected, [
      { directoryName: "duplicate-capability", code: "extension_manifest_invalid", field: "capabilities" },
      { directoryName: "empty-capabilities", code: "extension_manifest_invalid", field: "capabilities" },
      { directoryName: "unknown-capability", code: "extension_capability_unknown", field: "capabilities" },
    ]);
  });
});

test("rejects an unsupported adapter protocol version", async () => {
  await withTempRoot(async (_base, root) => {
    mkdirSync(root, { recursive: true });
    writeExtension(root, "sibling", manifest("sibling"));
    writeExtension(root, "future-protocol", manifest("future-protocol", { adapterProtocolVersion: 2 }));
    const result = await discoverInstalledExtensions(root);
    assert.deepEqual(
      result.discovered.map((extension) => extension.adapterId),
      ["sibling"],
    );
    assert.deepEqual(result.rejected, [
      {
        directoryName: "future-protocol",
        code: "extension_protocol_version_unsupported",
        field: "adapterProtocolVersion",
      },
    ]);
  });
});

test("accepts harmless optional author, license, and safe relative icon metadata", async () => {
  await withTempRoot(async (_base, root) => {
    mkdirSync(root, { recursive: true });
    writeExtension(
      root,
      "metadata-rich",
      manifest("metadata-rich", {
        author: "Ada Lovelace",
        license: "MIT",
        icon: "assets/icon.png",
      }),
      { "index.js": "export const loaded = false;\n", "assets/icon.png": "icon" },
    );
    const result = await discoverInstalledExtensions(root);
    assert.equal(result.rejected.length, 0);
    assert.equal(result.discovered.length, 1);
    const [extension] = result.discovered;
    assert.ok(extension);
    assert.equal(extension.author, "Ada Lovelace");
    assert.equal(extension.license, "MIT");
    assert.equal(extension.icon, "assets/icon.png");
  });
});

test("rejects unsafe icon traversal with the icon field and never leaks the raw path", async () => {
  await withTempRoot(async (_base, root) => {
    mkdirSync(root, { recursive: true });
    writeExtension(root, "sibling", manifest("sibling"));
    const unsafeIcons = ["../icon.png", "..\\icon.png", "/absolute/icon.png", "nested/../../icon.png"];
    for (const [index, icon] of unsafeIcons.entries()) {
      const directoryName = `unsafe-icon-${index}`;
      writeExtension(root, directoryName, manifest(directoryName, { icon }));
    }
    const result = await discoverInstalledExtensions(root);
    assert.deepEqual(
      result.discovered.map((extension) => extension.adapterId),
      ["sibling"],
    );
    assert.equal(result.rejected.length, unsafeIcons.length);
    for (const rejected of result.rejected) {
      assert.equal(rejected.code, "extension_path_unsafe", rejected.directoryName);
      assert.equal(rejected.field, "icon", rejected.directoryName);
      assert.ok(!Object.hasOwn(rejected, "value"), "rejection must not carry the raw payload");
    }
    const serialized = JSON.stringify(result.rejected);
    for (const icon of unsafeIcons) {
      assert.ok(!serialized.includes(icon), `rejection leaked raw icon path ${icon}`);
    }
  });
});

test("rejects invalid optional author and license metadata with bounded field names", async () => {
  await withTempRoot(async (_base, root) => {
    mkdirSync(root, { recursive: true });
    writeExtension(root, "sibling", manifest("sibling"));
    writeExtension(root, "empty-author", manifest("empty-author", { author: "" }));
    writeExtension(root, "invalid-license-type", manifest("invalid-license-type", { license: 42 }));
    writeExtension(root, "overlong-author", manifest("overlong-author", { author: "a".repeat(129) }));
    writeExtension(root, "overlong-license", manifest("overlong-license", { license: "l".repeat(65) }));
    const result = await discoverInstalledExtensions(root);
    assert.deepEqual(
      result.discovered.map((extension) => extension.adapterId),
      ["sibling"],
    );
    assert.deepEqual(result.rejected, [
      { directoryName: "empty-author", code: "extension_manifest_invalid", field: "author" },
      { directoryName: "invalid-license-type", code: "extension_manifest_invalid", field: "license" },
      { directoryName: "overlong-author", code: "extension_manifest_invalid", field: "author" },
      { directoryName: "overlong-license", code: "extension_manifest_invalid", field: "license" },
    ]);
  });
});

test("caps scanned directory entries and rejected records while reporting truncation", async () => {
  await withTempRoot(async (_base, root) => {
    mkdirSync(root, { recursive: true });
    for (let index = 0; index < MAX_EXTENSION_SCAN_ENTRIES + 5; index += 1) {
      const name = `ext-${String(index).padStart(3, "0")}`;
      mkdirSync(join(root, name), { recursive: true });
    }
    const result = await discoverInstalledExtensions(root);
    assert.equal(result.discovered.length, 0);
    assert.equal(result.rejected.length, MAX_REJECTED_EXTENSIONS);
    assert.ok(
      result.rejected.some((entry) => entry.directoryName === "extensions" && entry.code === "extension_read_failed"),
      "truncation must surface a root rejection entry",
    );
  });
});

test("loads and registers valid extension bindings while rejecting missing binding exports", async () => {
  await withTempRoot(async (base, root) => {
    mkdirSync(root, { recursive: true });
    const extensionHostModuleUrl = pathToFileURL(join(import.meta.dirname, "..", "extension-host.js")).href;
    writeExtension(root, "valid-game", manifest("valid-game"), {
      "package.json": '{"type":"module"}\n',
      "index.js": [
        `import { installGameExtensionHostBinding } from ${JSON.stringify(extensionHostModuleUrl)};`,
        'export const sentinel = { marker: "loaded-from-extension" };',
        "export function installExtensionHostBinding() {",
        "  installGameExtensionHostBinding({ defaultCompanionPreset: sentinel });",
        "}",
      ].join("\n"),
    });
    writeExtension(root, "missing-export", manifest("missing-export"), {
      "index.js": "export const notABinding = true;\n",
    });
    const secondaryRoot = join(base, "extensions-secondary");
    mkdirSync(secondaryRoot, { recursive: true });
    writeExtension(secondaryRoot, "valid-game", manifest("valid-game"), {
      "index.js": "export function installExtensionHostBinding() { throw new Error('duplicate_should_not_run'); }\n",
    });

    const single = await loadInstalledExtensionBindings(root);
    assert.deepEqual(single.loaded, ["valid-game"]);
    assert.deepEqual(single.rejected, [
      { directoryName: "missing-export", code: "extension_entrypoint_missing", field: "entrypoint" },
    ]);
    assert.equal(
      Reflect.get(optionalGameExtensionHostBinding() ?? {}, "defaultCompanionPreset")?.marker,
      "loaded-from-extension",
    );

    const combined = await loadInstalledExtensionBindingsFromRoots([root, secondaryRoot]);
    assert.deepEqual(combined.loaded, ["valid-game"]);
    assert.deepEqual(combined.rejected, [
      { directoryName: "missing-export", code: "extension_entrypoint_missing", field: "entrypoint" },
    ]);
  });
});
