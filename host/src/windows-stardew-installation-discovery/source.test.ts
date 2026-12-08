import assert from "node:assert/strict";
import test from "node:test";
import { createWindowsSteamInstallationSource } from "./index.js";
import { normalizeWindowsPath } from "./internal.js";

const registryRoots = ["C:\\Steam 中文", "D:\\Steam32", "D:\\Steam32"] as const;
const libraryFolders = '"libraryfolders" { "0" { "path" "E:\\\\Library 中文" } }';

test("non-Windows source is unavailable without querying registry or files", async () => {
  let queried = false;
  let read = false;
  const source = createWindowsSteamInstallationSource({
    platform: "linux",
    readRegistryRoots: async () => {
      queried = true;
      return registryRoots;
    },
    readFile: async () => {
      read = true;
      return libraryFolders;
    },
  });
  assert.deepEqual(await source.read(), { roots: [], diagnostics: ["source-unavailable"] });
  assert.equal(queried, false);
  assert.equal(read, false);
});

test("normalization rejects unsafe Windows paths and preserves valid Unicode", () => {
  assert.equal(normalizeWindowsPath(""), undefined);
  assert.equal(normalizeWindowsPath("C:\\"), undefined);
  assert.equal(normalizeWindowsPath("C:\\Steam\\\\Other"), undefined);
  assert.equal(normalizeWindowsPath("C:/Steam"), "C:\\Steam");
  assert.equal(normalizeWindowsPath("d:/steam"), "D:\\steam");
  assert.equal(normalizeWindowsPath("C:\\Steam\\..\\Other"), undefined);
  assert.equal(normalizeWindowsPath("C:\\Steam\\."), undefined);
  assert.equal(normalizeWindowsPath("C:\\Steam."), undefined);
  assert.equal(normalizeWindowsPath("C:\\Steam "), undefined);
  assert.equal(normalizeWindowsPath("relative\\Steam"), undefined);
  assert.equal(normalizeWindowsPath("C:\\Steam<bad"), undefined);
  assert.equal(normalizeWindowsPath("C:\\Steam\\bad\u0001"), undefined);
  assert.equal(normalizeWindowsPath(`C:\\${"x".repeat(32764)}`), `C:\\${"x".repeat(32764)}`);
  assert.equal(normalizeWindowsPath(`C:\\${"x".repeat(32766)}`), undefined);
  assert.equal(normalizeWindowsPath("c:\\Steam 中文"), "C:\\Steam 中文");
});

test("Windows source reads bounded registry roots and library folders with stable deduplication", async () => {
  const read: string[] = [];
  const source = createWindowsSteamInstallationSource({
    platform: "win32",
    readRegistryRoots: async () => registryRoots,
    readFile: async (path) => {
      read.push(path);
      return libraryFolders;
    },
  });
  const result = await source.read();
  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(result.roots, [
    ["steam-registry", "C:\\Steam 中文"],
    ["steam-registry", "D:\\Steam32"],
    ["steam-vdf", "E:\\Library 中文"],
  ]);
  assert.deepEqual(read, [
    "C:\\Steam 中文\\steamapps\\libraryfolders.vdf",
    "D:\\Steam32\\steamapps\\libraryfolders.vdf",
  ]);
});

test("Windows source skips malformed registry values without aborting discovery", async () => {
  const reads: string[] = [];
  const source = createWindowsSteamInstallationSource({
    platform: "win32",
    readRegistryRoots: async () => ["d:/steam", "not-a-path", "D:\\Steam"],
    readFile: async (path) => {
      reads.push(path);
      return libraryFolders;
    },
  });
  const result = await source.read();
  assert.deepEqual(result.roots, [
    ["steam-registry", "D:\\steam"],
    ["steam-vdf", "E:\\Library 中文"],
  ]);
  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(reads, ["D:\\steam\\steamapps\\libraryfolders.vdf"]);
});

test("Windows source preserves exact MAX_PATH roots but rejects overlong roots", async () => {
  const exactRoot = `C:\\${"x".repeat(32764)}`;
  let exactRead = false;
  const exact = createWindowsSteamInstallationSource({
    platform: "win32",
    readRegistryRoots: async () => [exactRoot],
    readFile: async () => {
      exactRead = true;
      return "";
    },
  });
  assert.deepEqual(await exact.read(), {
    roots: [["steam-registry", exactRoot]],
    diagnostics: ["vdf-malformed", "source-unavailable"],
  });
  assert.equal(exactRead, false);

  const overlongRoot = `C:\\${"x".repeat(32765)}`;
  let overlongRead = false;
  const overlong = createWindowsSteamInstallationSource({
    platform: "win32",
    readRegistryRoots: async () => [overlongRoot],
    readKnownLocationRoots: async () => [],
    readFile: async () => {
      overlongRead = true;
      return "";
    },
  });
  assert.deepEqual(await overlong.read(), { roots: [], diagnostics: ["registry-unavailable", "source-unavailable"] });
  assert.equal(overlongRead, false);

  const oversized = createWindowsSteamInstallationSource({
    platform: "win32",
    readRegistryRoots: async () => ["C:\\Steam"],
    readFile: async () => "x".repeat(4 * 1024 * 1024 + 1),
  });
  assert.deepEqual(await oversized.read(), {
    roots: [["steam-registry", "C:\\Steam"]],
    diagnostics: ["vdf-malformed", "source-unavailable"],
  });
});

test("Windows source reports registry unavailable, permission failure, and malformed metadata", async () => {
  const unavailable = createWindowsSteamInstallationSource({
    platform: "win32",
    readRegistryRoots: async () => {
      throw new Error("access denied");
    },
    readKnownLocationRoots: async () => [],
  });
  assert.deepEqual(await unavailable.read(), {
    roots: [],
    diagnostics: ["registry-unavailable", "source-unavailable"],
  });

  const unreadable = createWindowsSteamInstallationSource({
    platform: "win32",
    readRegistryRoots: async () => ["C:\\Steam"],
    readFile: async () => {
      throw new Error("access denied");
    },
  });
  assert.deepEqual(await unreadable.read(), {
    roots: [["steam-registry", "C:\\Steam"]],
    diagnostics: ["vdf-unreadable", "source-unavailable"],
  });

  const malformed = createWindowsSteamInstallationSource({
    platform: "win32",
    readRegistryRoots: async () => ["C:\\Steam"],
    readFile: async () => '"libraryfolders" { "0" { "path" "not-a-windows-path" } }',
  });
  assert.deepEqual(await malformed.read(), {
    roots: [["steam-registry", "C:\\Steam"]],
    diagnostics: ["vdf-malformed", "source-unavailable"],
  });
});

test("Windows source falls back to bounded known locations when the registry names no Steam client", async () => {
  const reads: string[] = [];
  const source = createWindowsSteamInstallationSource({
    platform: "win32",
    readRegistryRoots: async () => [],
    readKnownLocationRoots: async () => ["C:\\Program Files (x86)\\Steam", "D:\\Steam"],
    readFile: async (path) => {
      reads.push(path);
      if (path === "D:\\Steam\\steamapps\\libraryfolders.vdf") return libraryFolders;
      throw new Error("not a readable Steam client");
    },
  });
  assert.deepEqual(await source.read(), {
    roots: [
      ["known-location", "D:\\Steam"],
      ["steam-vdf", "E:\\Library 中文"],
    ],
    diagnostics: ["registry-unavailable"],
  });
  assert.deepEqual(reads, [
    "C:\\Program Files (x86)\\Steam\\steamapps\\libraryfolders.vdf",
    "D:\\Steam\\steamapps\\libraryfolders.vdf",
  ]);
});

test("an empty registry with no known Steam client is still source-unavailable", async () => {
  const source = createWindowsSteamInstallationSource({
    platform: "win32",
    readRegistryRoots: async () => [],
    readKnownLocationRoots: async () => [],
  });
  assert.deepEqual(await source.read(), { roots: [], diagnostics: ["registry-unavailable", "source-unavailable"] });
});

test("a known location that is not a readable Steam client is skipped, not named as a source failure", async () => {
  const reads: string[] = [];
  const source = createWindowsSteamInstallationSource({
    platform: "win32",
    readRegistryRoots: async () => [],
    readKnownLocationRoots: async () => ["C:\\Steam"],
    readFile: async (path) => {
      reads.push(path);
      throw new Error("access denied");
    },
  });
  assert.deepEqual(await source.read(), { roots: [], diagnostics: ["registry-unavailable", "source-unavailable"] });
  assert.deepEqual(reads, ["C:\\Steam\\steamapps\\libraryfolders.vdf"]);
});

test("Windows source smoke is skipped outside Windows", async (t) => {
  if (process.platform !== "win32") {
    t.skip(
      "not measured on a POSIX host: the smoke reads this machine's own Steam registry through PowerShell and the library VDF off the Windows filesystem, so there is nothing to read here; CI's windows-latest `pnpm test` job is where it runs.",
    );
    return;
  }
  const result = await createWindowsSteamInstallationSource().read();
  assert.ok(
    result.diagnostics.every((diagnostic) =>
      ["registry-unavailable", "vdf-unreadable", "vdf-malformed", "source-unavailable"].includes(diagnostic),
    ),
  );
  assert.ok(result.roots.every(([, root]) => /^[A-Z]:\\/.test(root)));
});
